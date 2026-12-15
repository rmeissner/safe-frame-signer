/**
 * Gas benchmark on the devnet: the same ETH transfer (0.1 ETH to a fresh address) from an EOA with default code, from
 * a `FrameAccount` and from an EOA as a regular transaction. See docs/gas.md. Needs RPC_URL, CHAIN_ID and PRIVATE_KEY
 * (environment or devnet/.env), and the deployment from `script/DeployDevnet.s.sol` (deployments/devnet.json).
 *
 *   E. EOA with default code, frame tx: PROOF (secp256k1), VERIFY (target null), SENDER.
 *   F. FrameAccount (secp256k1), frame tx: PROOF, VERIFY (`frameAccountVerifyFrame`), SENDER.
 *   G. FrameAccount (leanSPHINCS), frame tx: PROOF (leanSPHINCS), VERIFY, SENDER.
 *   H. EOA, regular EIP-1559 value transfer.
 * Every sender is warmed up with one transfer, then each variant is measured RUNS times and the median is reported.
 */
import { existsSync, readFileSync } from "node:fs";
import { type Address, type Hex, createPublicClient, createWalletClient, defineChain, hexToBigInt, http, pad, parseEther, size } from "viem";
import { generatePrivateKey, privateKeyToAccount, privateKeyToAddress } from "viem/accounts";
import {
  FrameMode,
  LEANSPHINCS_SIGNATURE_LENGTH,
  LEANSPHINCS_VERIFIER,
  SECP256K1_VERIFIER,
  type Frame,
  type FrameTx,
  computeSigHash,
  computeTxHash,
  frameAccountAddress,
  frameAccountFactoryAbi,
  frameAccountVerifyFrame,
  getSenderNonce,
  leanSphincsProofFrame,
  leanSphincsSigner,
  secp256k1ProofFrame,
  sendFrameTx,
  serializeFrameTx,
  signCanonicalProof,
  waitForFrameTxReceipt,
} from "../src/index.js";

const RUNS = 3;
const VALUE = parseEther("0.1");

// Load devnet/.env like dotenv would, with Node's built-in loader. Variables already in the environment win.
const envFile = new URL("../../devnet/.env", import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);
const env = process.env;
function fail(message: string): never {
  throw new Error(message);
}
const need = (name: string): string => env[name] ?? fail(`${name} is not set (environment or devnet/.env)`);
const check = (condition: boolean, message: string) => condition || fail(`assertion failed: ${message}`);

const { frameAccountFactory: factory } = JSON.parse(
  readFileSync(new URL("../../deployments/devnet.json", import.meta.url), "utf8"),
) as { frameAccountFactory: Address };
const creationCode = /hex"([0-9a-f]+)"/.exec(
  readFileSync(new URL("../../src/generated/FrameAccountCode.sol", import.meta.url), "utf8"),
)?.[1];
const chain = defineChain({
  id: Number(need("CHAIN_ID")),
  name: "devnet",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [need("RPC_URL")] } },
});
const relayer = privateKeyToAccount(need("PRIVATE_KEY") as Hex);
const client = createPublicClient({ chain, transport: http() });
const wallet = createWalletClient({ account: relayer, chain, transport: http() });

const GAS = 30_000_000n; // regular transactions: the devnet charges state gas (EIP-8037), unused gas is not charged
const send = async (hash: Hex) => {
  const receipt = await client.waitForTransactionReceipt({ hash });
  check(receipt.status === "success", `transaction ${hash} failed`);
  return receipt;
};
const frame = (f: Partial<Frame> & Pick<Frame, "mode">): Frame => ({
  flags: 0,
  target: null,
  gasLimit: 50_000n,
  stateGasLimit: 0n,
  value: 0n,
  data: "0x",
  ...f,
});
const median = (xs: bigint[]) => [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))[Math.floor(xs.length / 2)] ?? fail("no values");

/** The proof frame of a claim key: a placeholder in the transaction, replaced by the signature over the signature hash. */
type Claim = { verifier: Address; key: Hex; placeholder: Frame; canonical: (tx: FrameTx, index: number) => Promise<FrameTx> };
function secpClaim(privateKey: Hex): Claim {
  const address = privateKeyToAddress(privateKey);
  return {
    verifier: SECP256K1_VERIFIER,
    key: pad(address.toLowerCase() as Hex, { size: 32 }),
    placeholder: secp256k1ProofFrame(address),
    canonical: (tx, index) => signCanonicalProof(tx, index, privateKey),
  };
}
async function leanClaim(): Promise<Claim> {
  const s = await leanSphincsSigner(); // random key, signing takes about 40 ms
  return {
    verifier: LEANSPHINCS_VERIFIER,
    key: s.key,
    placeholder: leanSphincsProofFrame(s.publicKey, `0x${"00".repeat(LEANSPHINCS_SIGNATURE_LENGTH)}`),
    canonical: async (tx, index) => {
      const sig = await s.sign(computeSigHash(tx)); // the hash elides proofs, so the placeholder is enough
      return { ...tx, frames: tx.frames.map((f, i) => (i === index ? leanSphincsProofFrame(s.publicKey, sig) : f)) };
    },
  };
}

interface Variant {
  name: string;
  /** `null`: a regular transaction signed by the EOA with `eoaKey` */
  sender: Address;
  claim: Claim | null;
  verify: Frame;
  eoaKey?: Hex;
}
interface Measurement {
  total: bigint;
  frames: bigint[];
  execution: bigint;
  state: bigint;
  bytes: number;
}

async function transfer(v: Variant): Promise<Measurement> {
  const to = privateKeyToAddress(generatePrivateKey()); // fresh recipient: the account is created by the transfer
  let m: Measurement;
  if (v.claim) {
    let tx: FrameTx = {
      chainId: BigInt(chain.id),
      nonce: await getSenderNonce(client, v.sender),
      sender: v.sender,
      frames: [
        v.claim.placeholder,
        v.verify,
        frame({ mode: FrameMode.SENDER, target: to, value: VALUE, gasLimit: 50_000n, stateGasLimit: 1_000_000n }),
      ],
      maxFee: 10_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
      blobVersionedHashes: [],
    };
    tx = await v.claim.canonical(tx, 0);
    const hash = await sendFrameTx(client, tx);
    check(hash === computeTxHash(tx), `${v.name}: node transaction hash equals the local one`);
    const receipt = await waitForFrameTxReceipt(client, hash);
    check(receipt.status === "success", `${v.name}: transaction failed`);
    const frames = (receipt.raw.frameReceipts ?? []) as Record<string, string>[];
    check(frames.length === tx.frames.length && frames.every((f) => f.status === "0x1"), `${v.name}: every frame succeeded`);
    const sender = frames[frames.length - 1] ?? fail("no frame receipts");
    m = {
      total: receipt.gasUsed,
      frames: frames.map((f) => hexToBigInt(f.gasUsed as Hex)),
      execution: hexToBigInt((sender.executionGasUsed ?? "0x0") as Hex),
      state: hexToBigInt((sender.stateGasUsed ?? "0x0") as Hex),
      bytes: size(serializeFrameTx(tx)),
    };
  } else {
    const eoa = privateKeyToAccount(v.eoaKey ?? fail("no key"));
    const raw = await eoa.signTransaction({
      type: "eip1559",
      chainId: chain.id,
      nonce: await client.getTransactionCount({ address: v.sender }),
      to,
      value: VALUE,
      gas: GAS,
      maxFeePerGas: 10_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
    });
    const receipt = await send(await client.sendRawTransaction({ serializedTransaction: raw }));
    m = { total: receipt.gasUsed, frames: [], execution: 0n, state: 0n, bytes: size(raw) };
  }
  check((await client.getBalance({ address: to })) === VALUE, `${v.name}: recipient received the value`);
  return m;
}

// Setup: an EOA for E and H, a secp256k1 account for F and a leanSPHINCS account for G, each funded with 2 ETH.
const eoaKey = generatePrivateKey();
const eoa = privateKeyToAddress(eoaKey);
const secp = secpClaim(generatePrivateKey());
const lean = await leanClaim();
const accountOf = (c: Claim) => frameAccountAddress(factory, `0x${creationCode}`, c.verifier, c.key);
const deployAccount = async (c: Claim) =>
  wallet.writeContract({ address: factory, abi: frameAccountFactoryAbi, functionName: "deploy", args: [c.verifier, c.key], gas: GAS });
for (const c of [secp, lean]) {
  check(
    (await client.readContract({ address: factory, abi: frameAccountFactoryAbi, functionName: "predict", args: [c.verifier, c.key] })) === accountOf(c),
    "factory prediction equals the client's",
  );
  await send(await deployAccount(c));
}
for (const a of [eoa, accountOf(secp), accountOf(lean)]) await send(await wallet.sendTransaction({ to: a, value: parseEther("2") }));
check(((await client.getCode({ address: accountOf(secp) })) ?? "0x") !== "0x", "account has code");

const variants: Variant[] = [
  { name: "E EOA, frame tx", sender: eoa, claim: secpClaim(eoaKey), verify: frame({ mode: FrameMode.VERIFY, flags: 3 }) },
  { name: "F FrameAccount secp256k1, frame tx", sender: accountOf(secp), claim: secp, verify: frameAccountVerifyFrame() },
  { name: "G FrameAccount leanSPHINCS, frame tx", sender: accountOf(lean), claim: lean, verify: frameAccountVerifyFrame() },
  { name: "H EOA, EIP-1559 tx", sender: eoa, claim: null, verify: frame({ mode: FrameMode.VERIFY }), eoaKey },
];

const rows: string[][] = [];
const extras: string[] = [];
for (const v of variants) {
  await transfer(v); // warm-up: nonce and balance of the sender are no longer fresh
  const runs: Measurement[] = [];
  for (let i = 0; i < RUNS; i++) runs.push(await transfer(v));
  const total = median(runs.map((m) => m.total));
  const first = runs[0] ?? fail("no runs");
  const sum = median(runs.map((m) => m.frames.reduce((a, b) => a + b, 0n)));
  const frames = first.frames.map((_, i) => median(runs.map((m) => m.frames[i] ?? 0n)));
  const frameTx = v.claim !== null;
  rows.push([
    v.name,
    String(total),
    String(total - sum),
    frameTx ? frames.join(" / ") : "none",
    frameTx ? `${median(runs.map((m) => m.execution))} / ${median(runs.map((m) => m.state))}` : "none",
    String(median(runs.map((m) => BigInt(m.bytes)))),
    runs.map((m) => m.total).join(", "),
  ]);
  extras.push(`${v.name}: frames [${first.frames.join(", ")}]`);
}

const header = ["Variant", "Total gas", "Non-frame gas", "Frame gas (PROOF / VERIFY / SENDER)", "SENDER execution / state gas", "Tx bytes", "Totals of the runs"];
console.log(`\n| ${header.join(" | ")} |\n|${header.map(() => "---").join("|")}|`);
for (const r of rows) console.log(`| ${r.join(" | ")} |`);
console.log("\nNon-frame gas = total - sum of frame gas. Tx bytes: serialized frame tx (E, F, G) or signed regular tx (H).");
for (const e of extras) console.log(e);

// Deployment of a FrameAccount by the relayer (a third account pays, as in the main path), fresh keys, as regular txs.
const deploys: bigint[] = [];
let runtimeSize = 0;
for (let i = 0; i < RUNS; i++) {
  const c = secpClaim(generatePrivateKey());
  deploys.push((await send(await deployAccount(c))).gasUsed);
  runtimeSize = size((await client.getCode({ address: accountOf(c) })) ?? "0x");
}
console.log(`\n| Deployment | Gas used (3 runs) | Median |\n|---|---|---|`);
console.log(`| FrameAccountFactory.deploy (FrameAccount, runtime code ${runtimeSize} bytes) | ${deploys.join(", ")} | ${median(deploys)} |`);
