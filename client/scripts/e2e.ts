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
  pad,
  parseAbi,
  parseEther,
  toEventSelector,
  zeroAddress,
} from "viem";
import { generatePrivateKey, privateKeyToAccount, privateKeyToAddress } from "viem/accounts";
import {
  APPROVE_EXECUTION_AND_PAYMENT,
  FrameMode,
  SECP256K1_VERIFIER,
  type Frame,
  type FrameTx,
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

// 1. Contracts: a FrameSigner for a fresh key and a Safe that it owns alone.
const ownerKey = generatePrivateKey();
const ownerAddress = privateKeyToAddress(ownerKey);
const claimKey = pad(ownerAddress, { size: 32 });
const factoryAbi = parseAbi([
  "function deploy(address verifier, bytes32 key) returns (address)",
  "function predict(address verifier, bytes32 key) view returns (address)",
]);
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

const proxyFactoryAbi = parseAbi([
  "function createProxyWithNonce(address singleton, bytes initializer, uint256 saltNonce) returns (address)",
]);
const safeAbi = parseAbi([
  "function setup(address[] owners, uint256 threshold, address to, bytes data, address fallbackHandler, address paymentToken, uint256 payment, address paymentReceiver)",
  "function nonce() view returns (uint256)",
  "event ExecutionSuccess(bytes32 txHash, uint256 payment)",
]);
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
console.log(`FrameSigner ${signer} (key ${ownerAddress}), Safe ${safe} funded with ${formatEther(await client.getBalance({ address: safe }))} ETH`);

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

async function runSafeTransfer(label: string, withOwnerProof: boolean) {
  const to = privateKeyToAddress(generatePrivateKey());
  const value = parseEther("0.5");
  const safeNonce = await client.readContract({ address: safe, abi: safeAbi, functionName: "nonce" });
  const safeTx = { to, value, nonce: safeNonce };
  const msg = safeTxHash({ chainId: chain.id, safe, tx: safeTx });
  const execution = execTransactionData(safeTx, encodeSafeSignatures([frameSigner(signer)]));
  const proofs = withOwnerProof ? [await signedProofFrame(ownerKey, msg)] : [];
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
const ok = await runSafeTransfer("positive", true);
check(ok.receipt.status === "success", "receipt status is success");
check(ok.frameStatus.every((s) => s === "ok"), "every frame succeeded");
check(ok.safeNonceAfter === ok.safeNonce + 1n, "Safe nonce incremented");
check(ok.toAfter - ok.toBefore === ok.value, "recipient received 0.5 ETH");
check(ok.safeBefore - ok.safeAfter === ok.value, "Safe balance decreased by 0.5 ETH");
const successTopic = toEventSelector("ExecutionSuccess(bytes32,uint256)");
const logs = (ok.receipt.raw.logs ?? []) as { address: string; topics: string[]; data: string }[];
check(
  logs.some((l) => l.address.toLowerCase() === safe.toLowerCase() && l.topics[0] === successTopic),
  "Safe emitted ExecutionSuccess",
);
console.log(`[positive] OK: Safe nonce ${ok.safeNonce} -> ${ok.safeNonceAfter}, recipient +${formatEther(ok.value)} ETH`);

// 4. Negative case: the same transfer without the owner's proof frame.
const bad = await runSafeTransfer("negative", false);
// The node includes the transaction (the relayer's frames are valid and it pays); a submission error fails the run.
// The proof frames and VERIFY succeed, the SENDER frame reverts with GS024 (traced with debug_traceTransaction):
// the FrameSigner's HASCLAIM finds no claim for the Safe transaction hash, so isValidSignature returns 0xffffffff.
check(bad.receipt.status === "reverted", "receipt status is reverted");
check(bad.frameStatus.join() === "ok,ok,reverted", `frame statuses ok,ok,reverted, got ${bad.frameStatus.join()}`);
check(bad.toAfter === bad.toBefore, "recipient balance unchanged");
check(bad.safeAfter === bad.safeBefore, "Safe balance unchanged");
check(bad.safeNonceAfter === bad.safeNonce, "Safe nonce unchanged");
console.log(`[negative] OK: included, SENDER frame reverted (GS024), Safe nonce and balances unchanged`);
