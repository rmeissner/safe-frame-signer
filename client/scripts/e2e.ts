/**
 * End-to-end run on the devnet: a Safe whose only owner is a `FrameSigner` executes a transaction that is authorized
 * by a proof frame only. See docs/devnet.md. Needs RPC_URL, CHAIN_ID and PRIVATE_KEY (environment or devnet/.env),
 * and the deployment from `script/DeployDevnet.s.sol` (deployments/devnet.json).
 */
import { existsSync, readFileSync } from "node:fs";
import {
  type Address,
  type Hex,
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeFunctionData,
  formatEther,
  http,
  keccak256,
  pad,
  parseAbi,
  parseEther,
  toEventSelector,
  toHex,
  zeroAddress,
} from "viem";
import { generatePrivateKey, privateKeyToAccount, privateKeyToAddress } from "viem/accounts";
import {
  APPROVE_EXECUTION_AND_PAYMENT,
  FrameMode,
  SECP256K1_VERIFIER,
  type Frame,
  type FrameTx,
  type FrameTxReceipt,
  LEANSPHINCS_PROOF_GAS_LIMIT,
  LEANSPHINCS_PUBLIC_KEY_LENGTH,
  LEANSPHINCS_VERIFIER,
  leanSphincsSigner,
  signLeanSphincsProof,
  computeTxHash,
  encodeSafeSignatures,
  execTransactionData,
  frameSigner,
  getSenderNonce,
  safeTxHash,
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

// Deployments need far more gas than their EVM execution, because the devnet charges state gas (EIP-8037).
const GAS = 30_000_000n;
const send = async (hash: Hex) => {
  const receipt = await client.waitForTransactionReceipt({ hash });
  check(receipt.status === "success", `transaction ${hash} failed`);
  return receipt;
};

// 1. Contracts: a FrameSigner for a claim key and a Safe that it owns alone, funded with 2 ETH.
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
  "event ExecutionSuccess(bytes32 txHash, uint256 payment)",
]);
type Transfer = {
  receipt: FrameTxReceipt;
  frameStatus: string[];
  hash: Hex;
  to: Address;
  value: bigint;
  safeBefore: bigint;
  safeAfter: bigint;
  toBefore: bigint;
  toAfter: bigint;
  safeNonce: bigint;
  safeNonceAfter: bigint;
  msg: Hex;
};
type Owned = { signer: Address; safe: Address; ownerProofs: (msg: Hex) => Promise<Frame[]> };

async function deployOwnedSafe(verifier: Address, claimKey: Hex): Promise<{ signer: Address; safe: Address }> {
  const signer = await client.readContract({
    address: dep.frameSignerFactory,
    abi: factoryAbi,
    functionName: "predict",
    args: [verifier, claimKey],
  });
  await send(
    await wallet.writeContract({
      address: dep.frameSignerFactory,
      abi: factoryAbi,
      functionName: "deploy",
      args: [verifier, claimKey],
      gas: GAS,
    }),
  );
  const initializer = encodeFunctionData({
    abi: safeAbi,
    functionName: "setup",
    args: [[signer], 1n, zeroAddress, "0x", dep.fallbackHandler, zeroAddress, 0n, zeroAddress],
  });
  const proxyArgs = { address: dep.safeProxyFactory, abi: proxyFactoryAbi, functionName: "createProxyWithNonce" } as const;
  const saltNonce = BigInt(Date.now());
  const { result: safe } = await client.simulateContract({
    ...proxyArgs,
    args: [dep.safeSingleton, initializer, saltNonce],
    account: relayer,
    gas: GAS,
  });
  await send(await wallet.writeContract({ ...proxyArgs, args: [dep.safeSingleton, initializer, saltNonce], gas: GAS }));
  await send(await wallet.sendTransaction({ to: safe, value: parseEther("2") }));
  return { signer, safe };
}

const ownerKey = generatePrivateKey();
const ownerAddress = privateKeyToAddress(ownerKey);
const secp: Owned = {
  ...(await deployOwnedSafe(SECP256K1_VERIFIER, pad(ownerAddress, { size: 32 }))),
  ownerProofs: async (msg) => [await signedProofFrame(ownerKey, msg)],
};
console.log(`FrameSigner ${secp.signer} (key ${ownerAddress}), Safe ${secp.safe} funded with ${formatEther(await client.getBalance({ address: secp.safe }))} ETH`);

// 2. A frame transaction that makes the Safe pay `value` to `to`. Frame gas limits are generous: execution and state gas
// (EIP-8037) are limited separately, and the unused part is not charged.
const frame = (f: Partial<Frame> & Pick<Frame, "mode">): Frame => ({
  flags: 0,
  target: null,
  gasLimit: 50_000n,
  stateGasLimit: 0n,
  value: 0n,
  data: "0x",
  ...f,
});

async function runSafeTransfer(label: string, owned: Owned, opts?: { rejection?: undefined }): Promise<Transfer>;
async function runSafeTransfer(label: string, owned: Owned, opts: { rejection: RegExp }): Promise<undefined>;
async function runSafeTransfer(
  label: string,
  { signer, safe, ownerProofs }: Owned,
  { rejection }: { rejection?: RegExp } = {},
): Promise<Transfer | undefined> {
  const to = privateKeyToAddress(generatePrivateKey());
  const value = parseEther("0.5");
  const safeNonce = await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" });
  const safeTx = { to, value, nonce: safeNonce };
  const msg = safeTxHash({ chainId: chain.id, safe, tx: safeTx });
  const execution = execTransactionData(safeTx, encodeSafeSignatures([frameSigner(signer)]));
  const proofs = await ownerProofs(msg);
  const relayerProof = proofs.length; // index of the relayer's canonical proof frame
  let tx: FrameTx = {
    chainId: BigInt(chain.id),
    nonce: await getSenderNonce(client, relayer.address),
    sender: relayer.address,
    frames: [
      ...proofs,
      secp256k1ProofFrame(relayer.address),
      frame({ mode: FrameMode.VERIFY, flags: APPROVE_EXECUTION_AND_PAYMENT }),
      frame({ mode: FrameMode.SENDER, target: safe, gasLimit: 500_000n, stateGasLimit: 1_000_000n, data: execution }),
    ],
    maxFee: 10_000_000_000n,
    maxPriorityFeePerGas: 1_000_000_000n,
    blobVersionedHashes: [],
  };
  tx = await signCanonicalProof(tx, relayerProof, relayerKey);
  const [safeBefore, toBefore] = [await client.getBalance({ address: safe }), await client.getBalance({ address: to })];

  console.log(`\n[${label}] frames: ${tx.frames.map((f) => ["DEFAULT", "VERIFY", "SENDER", "PROOF"][f.mode]).join(", ")}`);
  if (rejection) {
    // The node must refuse the transaction on submission, with this specific error (not a transport failure).
    const error = await sendFrameTx(client, tx).then(
      () => fail(`[${label}] the node accepted a transaction that must be rejected`),
      (e: unknown) => e as Error,
    );
    const text = `${error.message} ${(error as { details?: string }).details ?? ""}`;
    check(rejection.test(text), `[${label}] rejection matches ${rejection}, got: ${text}`);
    console.log(`[${label}] rejected by the node: ${(error as { details?: string }).details ?? error.message}`);
    return undefined;
  }
  const hash = await sendFrameTx(client, tx);
  check(hash === computeTxHash(tx), "node transaction hash equals the local one");
  const receipt = await waitForFrameTxReceipt(client, hash);
  const [safeAfter, toAfter, safeNonceAfter] = [
    await client.getBalance({ address: safe }),
    await client.getBalance({ address: to }),
    await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" }),
  ];
  console.log(`[${label}] tx ${hash}: status ${receipt.status}, gas used ${receipt.gasUsed}`);
  const frames = (receipt.raw.frameReceipts ?? []) as { status: string; gasUsed: string }[];
  const frameStatus = frames.map((f) => (f.status === "0x1" ? "ok" : "reverted"));
  console.log(`[${label}] frame receipts: ${frames.map((f, i) => `${frameStatus[i]}/${BigInt(f.gasUsed)} gas`).join(", ")}`);
  return { receipt, frameStatus, hash, to, value, safeBefore, safeAfter, toBefore, toAfter, safeNonceAfter, safeNonce, msg };
}

// 3. Positive case: authorized by the proof frame only.
const ok = await runSafeTransfer("positive", secp);
check(ok.receipt.status === "success", "receipt status is success");
check(ok.frameStatus.every((s) => s === "ok"), "every frame succeeded");
check(ok.safeNonceAfter === ok.safeNonce + 1n, "Safe nonce incremented");
check(ok.toAfter - ok.toBefore === ok.value, "recipient received 0.5 ETH");
check(ok.safeBefore - ok.safeAfter === ok.value, "Safe balance decreased by 0.5 ETH");
const successTopic = toEventSelector("ExecutionSuccess(bytes32,uint256)");
const { safe } = secp;
const logs = (ok.receipt.raw.logs ?? []) as { address: string; topics: string[]; data: string }[];
check(
  logs.some((l) => l.address.toLowerCase() === safe.toLowerCase() && l.topics[0] === successTopic),
  "Safe emitted ExecutionSuccess",
);
console.log(`[positive] OK: Safe nonce ${ok.safeNonce} -> ${ok.safeNonceAfter}, recipient +${formatEther(ok.value)} ETH`);

// 4. Negative case: the same transfer without the owner's proof frame.
const bad = await runSafeTransfer("negative", { ...secp, ownerProofs: async () => [] });
// The node includes the transaction (the relayer's frames are valid and it pays); a submission error fails the run.
// The proof frames and VERIFY succeed, the SENDER frame reverts with GS024 (traced with debug_traceTransaction):
// the FrameSigner's HASCLAIM finds no claim for the Safe transaction hash, so isValidSignature returns 0xffffffff.
check(bad.receipt.status === "reverted", "receipt status is reverted");
check(bad.frameStatus.join() === "ok,ok,reverted", `frame statuses ok,ok,reverted, got ${bad.frameStatus.join()}`);
check(bad.toAfter === bad.toBefore, "recipient balance unchanged");
check(bad.safeAfter === bad.safeBefore, "Safe balance unchanged");
check(bad.safeNonceAfter === bad.safeNonce, "Safe nonce unchanged");
console.log(`[negative] OK: included, SENDER frame reverted (GS024), Safe nonce and balances unchanged`);

// 5. leanSPHINCS: the same flow with a post-quantum owner. The proof frame carries keccak256(pk) as claim key, msg, pk
// and the 5646-byte signature, and the node checks it with the LEANSPHINCS_VERIFIER precompile.
console.log("\n--- leanSPHINCS owner ---");
const sphincs = await leanSphincsSigner();
const lean: Owned = {
  ...(await deployOwnedSafe(LEANSPHINCS_VERIFIER, sphincs.key)),
  ownerProofs: async (msg) => [await signLeanSphincsProof(sphincs, msg)],
};
console.log(`FrameSigner ${lean.signer} (key ${sphincs.key}), Safe ${lean.safe}`);

// 5a. Positive: authorized by the leanSPHINCS proof frame only.
const leanOk = await runSafeTransfer("lean positive", lean);
check(leanOk.receipt.status === "success", "lean: receipt status is success");
check(leanOk.frameStatus.every((s) => s === "ok"), "lean: every frame succeeded");
check(leanOk.safeNonceAfter === leanOk.safeNonce + 1n, "lean: Safe nonce incremented");
check(leanOk.toAfter - leanOk.toBefore === leanOk.value, "lean: recipient received 0.5 ETH");
check(leanOk.safeBefore - leanOk.safeAfter === leanOk.value, "lean: Safe balance decreased by 0.5 ETH");
console.log(`[lean positive] OK: Safe nonce ${leanOk.safeNonce} -> ${leanOk.safeNonceAfter}, recipient +${formatEther(leanOk.value)} ETH`);

// 5b. A flipped signature byte: the node rejects the transaction when it runs the proof frame before the sender pays.
const SIG_OFFSET = 2 + 2 * (32 + 32 + LEANSPHINCS_PUBLIC_KEY_LENGTH); // hex index of the signature in the frame data
const flipByte = (f: Frame): Frame => {
  const at = SIG_OFFSET + 2 * 1000; // an arbitrary signature byte
  const flipped = (Number.parseInt(f.data.slice(at, at + 2), 16) ^ 0x01).toString(16).padStart(2, "0");
  return { ...f, data: `${f.data.slice(0, at)}${flipped}${f.data.slice(at + 2)}` as Hex };
};
await runSafeTransfer(
  "lean bad signature",
  { ...lean, ownerProofs: async (msg) => (await lean.ownerProofs(msg)).map(flipByte) },
  { rejection: /validation prefix execution failed/ },
);
console.log("[lean bad signature] OK: rejected by the node (validation prefix execution failed)");

// 5c. A valid proof over a different Safe transaction hash: included, the SENDER frame reverts with GS024.
const otherMsg = keccak256(toHex("another safe transaction hash"));
const wrong = await runSafeTransfer("lean wrong hash", {
  ...lean,
  ownerProofs: async () => [await signLeanSphincsProof(sphincs, otherMsg)],
});
check(wrong.receipt.status === "reverted", "lean wrong hash: receipt status is reverted");
check(wrong.frameStatus.join() === "ok,ok,ok,reverted", `lean wrong hash: frame statuses ok,ok,ok,reverted, got ${wrong.frameStatus.join()}`);
check(wrong.toAfter === wrong.toBefore, "lean wrong hash: recipient balance unchanged");
check(wrong.safeAfter === wrong.safeBefore, "lean wrong hash: Safe balance unchanged");
check(wrong.safeNonceAfter === wrong.safeNonce, "lean wrong hash: Safe nonce unchanged");
console.log("[lean wrong hash] OK: included, SENDER frame reverted (GS024), Safe nonce and balances unchanged");

// 5d. Proof frame gas limit one below the verifier's cost (21299): rejected by the node.
await runSafeTransfer(
  "lean low gas",
  {
    ...lean,
    ownerProofs: async (msg) => [
      { ...(await signLeanSphincsProof(sphincs, msg)), gasLimit: LEANSPHINCS_PROOF_GAS_LIMIT - 1n },
    ],
  },
  { rejection: /validation prefix execution failed/ },
);
console.log("[lean low gas] OK: rejected by the node");
