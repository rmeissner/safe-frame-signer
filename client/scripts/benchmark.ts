/**
 * Gas benchmark on the devnet: the same Safe transfer, authorized by a `FrameSigner` (proof frame + HASCLAIM) or by an
 * EOA owner (ECDSA, verified by the Safe with ecrecover). See docs/gas.md. Needs RPC_URL, CHAIN_ID and PRIVATE_KEY
 * (environment or devnet/.env), and the deployment from `script/DeployDevnet.s.sol` (deployments/devnet.json).
 *
 * Variants (all Safes have one owner and threshold 1):
 *   A. FrameSigner owner, frame tx: owner PROOF, relayer PROOF, VERIFY, SENDER -> execTransaction.
 *   B. EOA owner, frame tx: relayer PROOF, VERIFY, SENDER -> execTransaction with a static ECDSA signature.
 *   C. EOA owner, regular EIP-1559 tx from the relayer calling execTransaction with the same signature.
 *   D. FrameSigner owner with a leanSPHINCS key, frame tx as in A (the owner proof frame carries a 5646-byte signature).
 * Every Safe is warmed up with one transfer, then each variant is measured RUNS times. The recipient is a fresh
 * address every time, so each transfer also creates the recipient account, the same in all variants.
 */
import { existsSync, readFileSync } from "node:fs";
import {
  type Address,
  type Hex,
  concatHex,
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeFunctionData,
  hexToBigInt,
  http,
  pad,
  parseAbi,
  parseEther,
  size,
  toHex,
  zeroAddress,
} from "viem";
import { generatePrivateKey, privateKeyToAccount, privateKeyToAddress, sign } from "viem/accounts";
import {
  APPROVE_EXECUTION_AND_PAYMENT,
  FrameMode,
  LEANSPHINCS_VERIFIER,
  SECP256K1_VERIFIER,
  type Frame,
  type FrameTx,
  computeTxHash,
  encodeSafeSignatures,
  execTransactionData,
  frameSigner,
  leanSphincsSigner,
  getSenderNonce,
  safeTxHash,
  secp256k1ProofFrame,
  sendFrameTx,
  serializeFrameTx,
  signCanonicalProof,
  signLeanSphincsProof,
  signedProofFrame,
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

const dep = JSON.parse(readFileSync(new URL("../../deployments/devnet.json", import.meta.url), "utf8")) as Record<
  "safeSingleton" | "safeProxyFactory" | "fallbackHandler" | "frameSignerFactory",
  Address
>;
const chain = defineChain({
  id: Number(need("CHAIN_ID")),
  name: "devnet",
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [need("RPC_URL")] } },
});
const relayerKey = need("PRIVATE_KEY") as Hex;
const relayer = privateKeyToAccount(relayerKey);
const client = createPublicClient({ chain, transport: http() });
const wallet = createWalletClient({ account: relayer, chain, transport: http() });

// Generous limits: the devnet charges state gas (EIP-8037) on top of execution gas, and unused gas is not charged.
const GAS = 30_000_000n;
const send = async (hash: Hex) => {
  const receipt = await client.waitForTransactionReceipt({ hash });
  check(receipt.status === "success", `transaction ${hash} failed`);
  return receipt;
};

const factoryAbi = parseAbi([
  "function deploy(address verifier, bytes32 key) returns (address)",
  "function predict(address verifier, bytes32 key) view returns (address)",
]);
const proxyFactoryAbi = parseAbi([
  "function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce) returns (address)",
]);
const safeAbi = parseAbi([
  "function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)",
  "function nonce() view returns (uint256)",
]);

/** Gas used by `hash` and the numeric fields of the node's receipt other than `gasUsed` (e.g. state gas), if any. */
async function gasOf(hash: Hex) {
  await send(hash);
  const raw = (await client.request({ method: "eth_getTransactionReceipt", params: [hash] })) as Record<string, unknown>;
  const extra = Object.entries(raw)
    .filter(([k, x]) => /gas/i.test(k) && k !== "gasUsed" && k !== "cumulativeGasUsed" && !/price/i.test(k) && /^0x[0-9a-f]+$/i.test(String(x)))
    .map(([k, x]) => `${k}=${hexToBigInt(x as Hex)}`);
  return { gas: hexToBigInt(raw.gasUsed as Hex), extra: extra.join(" ") };
}
let lastProxyCreation = { gas: 0n, extra: "" };

/** A Safe with `owner` as only owner, funded with 2 ETH. Records the gas of the proxy creation. */
async function createSafe(owner: Address): Promise<Address> {
  const initializer = encodeFunctionData({
    abi: safeAbi,
    functionName: "setup",
    args: [[owner], 1n, zeroAddress, "0x", dep.fallbackHandler, zeroAddress, 0n, zeroAddress],
  });
  const args = [dep.safeSingleton, initializer, BigInt(Date.now())] as const;
  const call = { address: dep.safeProxyFactory, abi: proxyFactoryAbi, functionName: "createProxyWithNonce", args } as const;
  const { result: safe } = await client.simulateContract({ ...call, account: relayer, gas: GAS });
  lastProxyCreation = await gasOf(await wallet.writeContract({ ...call, gas: GAS }));
  await send(await wallet.sendTransaction({ to: safe, value: parseEther("2") }));
  return safe;
}

const frame = (f: Partial<Frame> & Pick<Frame, "mode">): Frame => ({
  flags: 0,
  target: null,
  gasLimit: 50_000n,
  stateGasLimit: 0n,
  value: 0n,
  data: "0x",
  ...f,
});

/** Static Safe signature `r ‖ s ‖ v` of an ECDSA owner, `v` in {27, 28}. */
async function ecdsaSignature(key: Hex, msg: Hex): Promise<Hex> {
  const { r, s, yParity } = await sign({ hash: msg, privateKey: key });
  return concatHex([r, s, toHex(27 + (yParity ?? 0), { size: 1 })]);
}

interface Variant {
  name: string;
  safe: Address;
  transport: "frame" | "eip1559";
  /** Safe `signatures` and, for variant A, the owner's proof frame. */
  authorize: (msg: Hex) => Promise<{ signatures: Hex; proof?: Frame }>;
}

interface Measurement {
  total: bigint;
  /** Gas used per frame (frame transactions) */
  frames: bigint[];
  /** Extra numeric fields of the SENDER frame receipt, if the node reports any */
  senderExtra: Record<string, bigint>;
  /** Transaction size in bytes (serialized frame tx, or the calldata of the regular tx) and its calldata gas */
  bytes: number;
  calldataGas: bigint;
  /** Zero and non-zero bytes of the concatenated frame data */
  dataBytes: [number, number];
}

const zeroCount = (data: Hex): [number, number] => {
  const bytes = data.slice(2).match(/../g) ?? [];
  const zeros = bytes.filter((b) => b === "00").length;
  return [zeros, bytes.length - zeros];
};
const calldataGas = (data: Hex) =>
  data.slice(2).match(/../g)?.reduce((gas, b) => gas + (b === "00" ? 4n : 16n), 0n) ?? 0n;

async function transfer(v: Variant): Promise<Measurement> {
  const to = privateKeyToAddress(generatePrivateKey()); // fresh recipient: the account is created by the transfer
  const nonce = await client.readContract({ address: v.safe, abi: safeAbi, functionName: "nonce" });
  const safeTx = { to, value: VALUE, nonce };
  const msg = safeTxHash({ chainId: chain.id, safe: v.safe, tx: safeTx });
  const { signatures, proof } = await v.authorize(msg);
  const execution = execTransactionData(safeTx, signatures);

  let measurement: Measurement;
  if (v.transport === "frame") {
    const proofs = proof ? [proof] : [];
    let tx: FrameTx = {
      chainId: BigInt(chain.id),
      nonce: await getSenderNonce(client, relayer.address),
      sender: relayer.address,
      frames: [
        ...proofs,
        secp256k1ProofFrame(relayer.address),
        frame({ mode: FrameMode.VERIFY, flags: APPROVE_EXECUTION_AND_PAYMENT }),
        frame({ mode: FrameMode.SENDER, target: v.safe, gasLimit: 500_000n, stateGasLimit: 1_000_000n, data: execution }),
      ],
      maxFee: 10_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
      blobVersionedHashes: [],
    };
    tx = await signCanonicalProof(tx, proofs.length, relayerKey);
    const hash = await sendFrameTx(client, tx);
    check(hash === computeTxHash(tx), "node transaction hash equals the local one");
    const receipt = await waitForFrameTxReceipt(client, hash);
    check(receipt.status === "success", `${v.name}: transaction failed`);
    const frames = (receipt.raw.frameReceipts ?? []) as Record<string, string>[];
    check(frames.length === tx.frames.length && frames.every((f) => f.status === "0x1"), `${v.name}: every frame succeeded`);
    const senderExtra = Object.fromEntries(
      Object.entries(frames[frames.length - 1] ?? {})
        .filter(([k, x]) => k !== "status" && k !== "gasUsed" && /^0x[0-9a-f]+$/i.test(String(x)))
        .map(([k, x]) => [k, hexToBigInt(x as Hex)]),
    );
    measurement = {
      total: receipt.gasUsed,
      frames: frames.map((f) => hexToBigInt(f.gasUsed as Hex)),
      senderExtra,
      bytes: size(serializeFrameTx(tx)),
      calldataGas: calldataGas(execution),
      dataBytes: zeroCount(concatHex(tx.frames.map((f) => f.data))),
    };
  } else {
    const receipt = await send(await wallet.sendTransaction({ to: v.safe, data: execution, gas: GAS }));
    measurement = { total: receipt.gasUsed, frames: [], senderExtra: {}, bytes: size(execution), calldataGas: calldataGas(execution), dataBytes: zeroCount(execution) };
  }
  check((await client.getBalance({ address: to })) === VALUE, `${v.name}: recipient received the value`);
  return measurement;
}

// Deployment: FrameSigner for fresh keys (an EOA owner needs no deployment), and Safe proxy creation for context.
const deploys: { gas: bigint; extra: string }[] = [];
let codeSize = 0;
for (let i = 0; i < RUNS; i++) {
  const key = pad(privateKeyToAddress(generatePrivateKey()), { size: 32 });
  const args = [SECP256K1_VERIFIER, key] as const;
  const address = await client.readContract({ address: dep.frameSignerFactory, abi: factoryAbi, functionName: "predict", args });
  deploys.push(
    await gasOf(await wallet.writeContract({ address: dep.frameSignerFactory, abi: factoryAbi, functionName: "deploy", args, gas: GAS })),
  );
  codeSize = size((await client.getCode({ address })) ?? "0x");
}
const proxies: { gas: bigint; extra: string }[] = [];
for (let i = 0; i < RUNS; i++) {
  await createSafe(privateKeyToAddress(generatePrivateKey()));
  proxies.push(lastProxyCreation);
}

// Setup: an ECDSA owner for B and C (one Safe each), a FrameSigner owner for A.
const ownerKey = generatePrivateKey();
const claimKey = pad(privateKeyToAddress(ownerKey), { size: 32 });
const signer = await client.readContract({
  address: dep.frameSignerFactory,
  abi: factoryAbi,
  functionName: "predict",
  args: [SECP256K1_VERIFIER, claimKey],
});
await send(
  await wallet.writeContract({
    address: dep.frameSignerFactory,
    abi: factoryAbi,
    functionName: "deploy",
    args: [SECP256K1_VERIFIER, claimKey],
    gas: GAS,
  }),
);
// Variant D: one random leanSPHINCS key for all runs (signing takes about 40 ms).
const sphincs = await leanSphincsSigner();
const sphincsSigner = await client.readContract({
  address: dep.frameSignerFactory,
  abi: factoryAbi,
  functionName: "predict",
  args: [LEANSPHINCS_VERIFIER, sphincs.key],
});
await send(
  await wallet.writeContract({
    address: dep.frameSignerFactory,
    abi: factoryAbi,
    functionName: "deploy",
    args: [LEANSPHINCS_VERIFIER, sphincs.key],
    gas: GAS,
  }),
);
const ecdsa = async (msg: Hex) => ({
  signatures: encodeSafeSignatures([
    { kind: "static" as const, owner: privateKeyToAddress(ownerKey), signature: await ecdsaSignature(ownerKey, msg) },
  ]),
});
const variants: Variant[] = [
  {
    name: "A FrameSigner, frame tx",
    safe: await createSafe(signer),
    transport: "frame",
    authorize: async (msg) => ({
      signatures: encodeSafeSignatures([frameSigner(signer)]),
      proof: await signedProofFrame(ownerKey, msg),
    }),
  },
  { name: "B EOA, frame tx", safe: await createSafe(privateKeyToAddress(ownerKey)), transport: "frame", authorize: ecdsa },
  { name: "C EOA, EIP-1559 tx", safe: await createSafe(privateKeyToAddress(ownerKey)), transport: "eip1559", authorize: ecdsa },
  {
    name: "D FrameSigner leanSPHINCS, frame tx",
    safe: await createSafe(sphincsSigner),
    transport: "frame",
    authorize: async (msg) => ({
      signatures: encodeSafeSignatures([frameSigner(sphincsSigner)]),
      proof: await signLeanSphincsProof(sphincs, msg),
    }),
  },
];

const rows: string[][] = [];
const extras: string[] = [];
for (const v of variants) {
  await transfer(v); // warm-up: Safe nonce and storage slots are no longer zero afterwards
  const runs: Measurement[] = [];
  for (let i = 0; i < RUNS; i++) runs.push(await transfer(v));
  const first = runs[0] ?? fail("no runs");
  const spread = (xs: bigint[]) => xs.reduce((a, b) => (a > b ? a : b)) - xs.reduce((a, b) => (a < b ? a : b));
  const framesSame = runs.every((m) => m.frames.join() === first.frames.join());
  const totalSpread = spread(runs.map((m) => m.total));
  const sum = first.frames.reduce((a, b) => a + b, 0n);
  const isFrame = v.transport === "frame";
  const sender = isFrame ? (first.frames[first.frames.length - 1] ?? 0n) : 0n;
  // Regular tx: execution = total - 21000 - calldata gas (assumes the EIP-7623 floor does not apply).
  const execution = isFrame ? sender : first.total - 21_000n - first.calldataGas;
  const proofs = isFrame ? sum - sender : 0n;
  rows.push([
    v.name,
    String(first.total),
    String(isFrame ? first.total - sum : first.total - execution),
    String(proofs),
    String(execution),
    String(first.calldataGas),
    String(first.bytes),
    `${isFrame ? `frames ${framesSame ? "identical" : "DIFFER"}, ` : ""}total spread ${totalSpread} (${runs.map((m) => m.total).join(", ")})`,
  ]);
  if (isFrame) {
    // Frame data pricing fitted on the devnet (see docs/gas.md): intrinsic = 12000 + 475 per frame + data bytes, with
    // data bytes at 4 (zero) / 16 (non-zero) gas in the standard cost and a flat 64 gas in the floor. The tx pays
    // max(standard + execution, floor) plus the state gas the SENDER receipt reports.
    const [zero, nonZero] = first.dataBytes;
    const state = first.senderExtra.stateGasUsed ?? 0n;
    const fixed = 12_000n + 475n * BigInt(first.frames.length);
    const standard = fixed + BigInt(zero) * 4n + BigInt(nonZero) * 16n + (sum - state);
    const floor = fixed + BigInt(zero + nonZero) * 64n;
    extras.push(
      `${v.name}: frame data ${zero + nonZero} bytes (${zero} zero, ${nonZero} non-zero); standard ${standard} (4/16), floor ${floor} (64/byte), state gas ${state}; model total ${state + (standard > floor ? standard : floor)} (${standard > floor ? "standard" : "floor"} binds), measured ${first.total}`,
    );
  }
  extras.push(`${v.name}: frames [${first.frames.join(", ")}], SENDER extra receipt fields ${JSON.stringify(first.senderExtra, (_, x) => (typeof x === "bigint" ? x.toString() : x))}`);
}

const header = ["Variant", "Total gas", "Non-frame gas", "Proof+VERIFY frames", "SENDER / execution", "execTransaction calldata gas", "Tx bytes", "Runs"];
console.log(`\n| ${header.join(" | ")} |\n|${header.map(() => "---").join("|")}|`);
for (const r of rows) console.log(`| ${r.join(" | ")} |`);
console.log(`\nNon-frame gas = total - sum of frame gas (intrinsic: tx base, tx and frame bytes). For C it is 21000 + calldata.
Runs: a different random recipient and signature each run changes the number of zero bytes (4 gas) vs non-zero bytes (16 gas) in the transaction, so totals may differ by a multiple of 12; frame gas does not depend on it.`);
console.log(`Tx bytes: serialized frame tx (A, B) or execTransaction calldata (C). Recipient: fresh address each run.\n`);
for (const e of extras) console.log(e);

const line = (name: string, runs: { gas: bigint; extra: string }[]) =>
  `| ${name} | ${runs[0]?.gas} | ${runs.every((r) => r.gas === runs[0]?.gas) ? "yes" : "NO"} (${runs.map((r) => r.gas).join(", ")}) | ${runs[0]?.extra || "none reported"} |`;
console.log(`\n| Deployment | Gas used | Deterministic | Other receipt gas fields |\n|---|---|---|---|`);
console.log(line("FrameSignerFactory.deploy (FrameSigner, runtime code " + codeSize + " bytes)", deploys));
console.log(line("SafeProxyFactory.createProxyWithNonce (Safe, 1 owner)", proxies));
console.log("EOA owner: no deployment (0 gas).");
