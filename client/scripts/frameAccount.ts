/**
 * End-to-end run on the devnet: `FrameAccount` senders (secp256k1 and leanSPHINCS) send frame transactions that are
 * authorized by a proof frame only. See docs/devnet.md. Needs RPC_URL, CHAIN_ID and PRIVATE_KEY (environment or
 * devnet/.env), and the deployment from `script/DeployDevnet.s.sol` (deployments/devnet.json).
 */
import { existsSync, readFileSync } from "node:fs";
import { type Address, type Hex, createPublicClient, createWalletClient, defineChain, formatEther, http, pad, parseAbi, parseEther } from "viem";
import { generatePrivateKey, privateKeyToAccount, privateKeyToAddress } from "viem/accounts";
import {
  FrameMode,
  FRAME_ACCOUNT_VERIFY_GAS_LIMIT,
  LEANSPHINCS_SIGNATURE_LENGTH,
  LEANSPHINCS_VERIFIER,
  SECP256K1_VERIFIER,
  type Frame,
  type FrameTx,
  computeSigHash,
  computeTxHash,
  deployFrameAccountFrame,
  frameAccountAddress,
  frameAccountFactoryAbi,
  frameAccountVerifyFrame,
  getSenderNonce,
  leanSphincsProofFrame,
  leanSphincsSigner,
  secp256k1ProofFrame,
  sendFrameTx,
  signCanonicalProof,
  signedProofFrame,
  waitForFrameTxReceipt,
} from "../src/index.js";

// Load devnet/.env like dotenv would, with Node's built-in loader. Variables already in the environment win.
const envFile = new URL("../../devnet/.env", import.meta.url);
if (existsSync(envFile)) process.loadEnvFile(envFile);
const env = process.env;
const need = (name: string): string => env[name] ?? fail(`${name} is not set (environment or devnet/.env)`);
function fail(message: string): never {
  throw new Error(message);
}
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
const accountAbi = parseAbi(["function verifier() view returns (address)", "function key() view returns (bytes32)"]);

// The proof frame of a claim key, built in three ways. `canonical` signs the signature hash (frame msg zero).
type Claim = {
  verifier: Address;
  key: Hex;
  placeholder: Frame;
  canonical: (tx: FrameTx, index: number) => Promise<FrameTx>;
  overMsg: (msg: Hex) => Promise<Frame>;
};
function secpClaim(privateKey: Hex): Claim {
  const address = privateKeyToAddress(privateKey);
  return {
    verifier: SECP256K1_VERIFIER,
    key: pad(address.toLowerCase() as Hex, { size: 32 }),
    placeholder: secp256k1ProofFrame(address),
    canonical: (tx, index) => signCanonicalProof(tx, index, privateKey),
    overMsg: (msg) => signedProofFrame(privateKey, msg),
  };
}
async function leanClaim(): Promise<Claim> {
  const s = await leanSphincsSigner();
  return {
    verifier: LEANSPHINCS_VERIFIER,
    key: s.key,
    placeholder: leanSphincsProofFrame(s.publicKey, `0x${"00".repeat(LEANSPHINCS_SIGNATURE_LENGTH)}`),
    canonical: async (tx, index) => {
      const sig = await s.sign(computeSigHash(tx)); // the hash elides proofs, so the placeholder is enough
      return { ...tx, frames: tx.frames.map((f, i) => (i === index ? leanSphincsProofFrame(s.publicKey, sig) : f)) };
    },
    overMsg: async (msg) => leanSphincsProofFrame(s.publicKey, await s.sign(msg), msg),
  };
}

const GAS = 30_000_000n; // regular transactions: the devnet charges state gas (EIP-8037), see docs/devnet.md
const wait = async (hash: Hex) => {
  const receipt = await client.waitForTransactionReceipt({ hash });
  check(receipt.status === "success", `transaction ${hash} failed`);
};
const frame = (f: Partial<Frame> & Pick<Frame, "mode">): Frame => ({
  flags: 0, target: null, gasLimit: 50_000n, stateGasLimit: 0n, value: 0n, data: "0x", ...f });
const names = ["DEFAULT", "VERIFY", "SENDER", "PROOF"];

type Opts = { by?: Claim; proof?: "canonical" | "none" | Frame; verify?: Frame; deploy?: Frame; nonce?: bigint };
/** PROOF (by the claim, unless overridden), [deploy], VERIFY, SENDER: `value` ETH to `to`. */
async function buildTx(sender: Address, claim: Claim, to: Address, value: bigint, o: Opts = {}): Promise<FrameTx> {
  const author = o.by ?? claim; // whose canonical proof frame it is
  const proof = o.proof === "none" ? [] : [typeof o.proof === "object" ? o.proof : author.placeholder];
  let tx: FrameTx = {
    chainId: BigInt(chain.id),
    nonce: o.nonce ?? (await getSenderNonce(client, sender)),
    sender,
    frames: [
      ...proof,
      ...(o.deploy ? [o.deploy] : []),
      o.verify ?? frameAccountVerifyFrame(),
      frame({ mode: FrameMode.SENDER, target: to, value, gasLimit: 50_000n, stateGasLimit: 1_000_000n }),
    ],
    maxFee: 10_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
    blobVersionedHashes: [],
  };
  if (o.proof === undefined || o.proof === "canonical") tx = await author.canonical(tx, 0);
  return tx;
}

const errorText = (e: unknown) => `${(e as Error).message} ${(e as { details?: string }).details ?? ""}`;
// The devnet can reject valid transactions shortly after it starts (docs/devnet.md), so positive cases retry that.
async function sendRetry(tx: FrameTx): Promise<Hex> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await sendFrameTx(client, tx);
    } catch (e) {
      if (attempt >= 5 || !/validation prefix execution failed/.test(errorText(e))) throw e;
      console.log(`  node rejected the transaction (attempt ${attempt}), retrying in 10 s`);
      await new Promise((r) => setTimeout(r, 10_000));
    }
  }
}

/** Sends the transfer and checks receipt, frames, balances and the sender's nonce. Returns the frame gas. */
async function transfer(label: string, sender: Address, claim: Claim, opts: Opts = {}): Promise<bigint[]> {
  const to = privateKeyToAddress(generatePrivateKey());
  const value = parseEther("0.5");
  const tx = await buildTx(sender, claim, to, value, opts);
  const before = await client.getBalance({ address: sender });
  console.log(`\n[${label}] frames: ${tx.frames.map((f) => names[f.mode]).join(", ")}, nonce ${tx.nonce}`);
  const hash = await sendRetry(tx);
  check(hash === computeTxHash(tx), `${label}: node transaction hash equals the local one`);
  const receipt = await waitForFrameTxReceipt(client, hash);
  const frames = (receipt.raw.frameReceipts ?? []) as { status: string; gasUsed: string }[];
  console.log(`[${label}] tx ${hash}: status ${receipt.status}, gas used ${receipt.gasUsed}`);
  console.log(`[${label}] frame receipts: ${frames.map((f) => `${f.status === "0x1" ? "ok" : "reverted"}/${BigInt(f.gasUsed)} gas`).join(", ")}`);
  check(receipt.status === "success", `${label}: receipt status is success`);
  check(frames.length === tx.frames.length && frames.every((f) => f.status === "0x1"), `${label}: every frame succeeded`);
  check((await client.getBalance({ address: to })) === value, `${label}: recipient received 0.5 ETH`);
  const spent = before - (await client.getBalance({ address: sender }));
  check(spent > value, `${label}: sender paid the value and the fee`);
  check((await getSenderNonce(client, sender)) === tx.nonce + 1n, `${label}: sender nonce incremented`);
  console.log(`[${label}] OK: recipient +0.5 ETH, sender -${formatEther(spent)} ETH, nonce ${tx.nonce} -> ${tx.nonce + 1n}`);
  return frames.map((f) => BigInt(f.gasUsed));
}

async function rejected(label: string, sender: Address, claim: Claim, opts: Opts,
  expected = /validation prefix execution failed/) {
  const tx = await buildTx(sender, claim, privateKeyToAddress(generatePrivateKey()), parseEther("0.5"), opts);
  console.log(`\n[${label}] frames: ${tx.frames.map((f) => names[f.mode]).join(", ")}`);
  const error = await sendFrameTx(client, tx).then(
    () => fail(`[${label}] the node accepted a transaction that must be rejected`),
    (e: unknown) => e,
  );
  check(expected.test(errorText(error)), `[${label}] node error, got: ${errorText(error)}`);
  console.log(`[${label}] rejected by the node: ${(error as { details?: string }).details ?? (error as Error).message}`);
}

async function runAccount(name: string, claim: Claim, other: Claim) {
  console.log(`\n--- ${name} account ---`);
  const account = await client.readContract({ address: factory, abi: frameAccountFactoryAbi, functionName: "predict", args: [claim.verifier, claim.key] });
  check(account === frameAccountAddress(factory, `0x${creationCode}`, claim.verifier, claim.key), "factory prediction equals the client's");
  await wait(await wallet.sendTransaction({ to: account, value: parseEther("2") }));
  await wait(await wallet.writeContract({ address: factory, abi: frameAccountFactoryAbi, functionName: "deploy", args: [claim.verifier, claim.key], gas: GAS }));
  check(((await client.getCode({ address: account })) ?? "0x") !== "0x", "account has code");
  check((await client.readContract({ address: account, abi: accountAbi, functionName: "verifier" })).toLowerCase() === claim.verifier, "verifier() getter");
  check((await client.readContract({ address: account, abi: accountAbi, functionName: "key" })) === claim.key, "key() getter");
  const nonce = await getSenderNonce(client, account);
  check(nonce === 1n, `a deployed account starts at nonce 1, got ${nonce}`);
  console.log(`FrameAccount ${account} (key ${claim.key}) deployed by the relayer, funded with 2 ETH, nonce ${nonce}`);

  const gas = await transfer(`${name} positive`, account, claim);
  await transfer(`${name} second`, account, claim);
  console.log(`[${name}] VERIFY frame charged ${gas[1]} gas (limit ${FRAME_ACCOUNT_VERIFY_GAS_LIMIT})`);

  const wrongMsg = pad("0x1234", { size: 32 });
  await rejected(`${name} no proof`, account, claim, { proof: "none" });
  await rejected(`${name} other key`, account, claim, { by: other });
  await rejected(`${name} non-canonical msg`, account, claim, { proof: await claim.overMsg(wrongMsg) });
  await rejected(`${name} VERIFY flags 0`, account, claim, { verify: { ...frameAccountVerifyFrame(), flags: 0 } }, /unrecognized validation prefix/);
  const low = { ...frameAccountVerifyFrame(), gasLimit: FRAME_ACCOUNT_VERIFY_GAS_LIMIT - 1n };
  await rejected(`${name} VERIFY gas limit ${low.gasLimit}`, account, claim, { verify: low });
  return account;
}

// 1. secp256k1 and leanSPHINCS accounts.
const secpKey = generatePrivateKey();
const secp = secpClaim(secpKey);
await runAccount("secp256k1", secp, secpClaim(generatePrivateKey()));
await runAccount("leanSPHINCS", await leanClaim(), await leanClaim());

// 2. The same secp256k1 key as an EOA with default code, for comparison.
const eoa = privateKeyToAddress(secpKey);
await wait(await wallet.sendTransaction({ to: eoa, value: parseEther("2") }));
console.log(`\n--- EOA ${eoa} (default code) ---`);
const eoaGas = await transfer("EOA positive", eoa, secp, { verify: frame({ mode: FrameMode.VERIFY, flags: 3 }) });
console.log(`[EOA] VERIFY frame charged ${eoaGas[1]} gas, SENDER frame ${eoaGas[2]} gas`);

// 3. Informational: deploy the account in the first frame transaction (DEFAULT frame before VERIFY). This puts the
// deployment in the validation prefix, which the public mempool limits (MAX_VERIFY_GAS), so rejection is not a failure.
console.log("\n--- informational: deploy frame in the first transaction ---");
const fresh = secpClaim(generatePrivateKey());
const freshAccount = frameAccountAddress(factory, `0x${creationCode}`, fresh.verifier, fresh.key);
await wait(await wallet.sendTransaction({ to: freshAccount, value: parseEther("2") }));
try {
  const tx = await buildTx(freshAccount, fresh, privateKeyToAddress(generatePrivateKey()), parseEther("0.5"), {
    deploy: deployFrameAccountFrame(factory, fresh.verifier, fresh.key),
    nonce: await getSenderNonce(client, freshAccount),
  });
  console.log(`[deploy frame] frames: ${tx.frames.map((f) => names[f.mode]).join(", ")}, nonce ${tx.nonce}`);
  const receipt = await waitForFrameTxReceipt(client, await sendFrameTx(client, tx));
  const frames = (receipt.raw.frameReceipts ?? []) as { status: string; gasUsed: string }[];
  console.log(`[deploy frame] accepted: status ${receipt.status}, frame receipts: ${frames.map((f) => `${f.status === "0x1" ? "ok" : "reverted"}/${BigInt(f.gasUsed)} gas`).join(", ")}`);
} catch (e) {
  console.log(`[deploy frame] not accepted (informational): ${(e as { details?: string }).details ?? (e as Error).message}`);
}
