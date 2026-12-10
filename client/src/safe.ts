import { type Address, type Hex, concatHex, encodeFunctionData, hashTypedData, hexToBigInt, pad, size, toHex } from "viem";

export interface SafeTx {
  to: Address;
  value?: bigint;
  data?: Hex;
  /** 0 = call, 1 = delegatecall */
  operation?: number;
  safeTxGas?: bigint;
  baseGas?: bigint;
  gasPrice?: bigint;
  gasToken?: Address;
  refundReceiver?: Address;
  nonce: bigint;
}

const ZERO: Address = "0x0000000000000000000000000000000000000000";

const SAFE_TX_TYPES = {
  SafeTx: [
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "data", type: "bytes" },
    { name: "operation", type: "uint8" },
    { name: "safeTxGas", type: "uint256" },
    { name: "baseGas", type: "uint256" },
    { name: "gasPrice", type: "uint256" },
    { name: "gasToken", type: "address" },
    { name: "refundReceiver", type: "address" },
    { name: "nonce", type: "uint256" },
  ],
} as const;

const withDefaults = (tx: SafeTx) => ({
  to: tx.to,
  value: tx.value ?? 0n,
  data: tx.data ?? "0x",
  operation: tx.operation ?? 0,
  safeTxGas: tx.safeTxGas ?? 0n,
  baseGas: tx.baseGas ?? 0n,
  gasPrice: tx.gasPrice ?? 0n,
  gasToken: tx.gasToken ?? ZERO,
  refundReceiver: tx.refundReceiver ?? ZERO,
  nonce: tx.nonce,
});

/** Safe v1.5.0 transaction hash (EIP-712). This is the `msg` that owners sign. */
export const safeTxHash = ({ chainId, safe, tx }: { chainId: bigint | number; safe: Address; tx: SafeTx }): Hex =>
  hashTypedData({
    domain: { chainId, verifyingContract: safe },
    types: SAFE_TX_TYPES,
    primaryType: "SafeTx",
    message: withDefaults(tx),
  });

/**
 * An owner's part of the `signatures` argument of `execTransaction`.
 * - `static`: a 65-byte signature (`r ‖ s ‖ v`), e.g. ECDSA with `v` in {27, 28}.
 * - `dynamic`: a contract signature, checked with ERC-1271 against `data`.
 */
export type SafeSigner =
  | { kind: "static"; owner: Address; signature: Hex }
  | { kind: "dynamic"; owner: Address; data: Hex };

/** A `FrameSigner` owner: a dynamic signature with empty data, because the claim is proven by a proof frame. */
export const frameSigner = (owner: Address): SafeSigner => ({ kind: "dynamic", owner, data: "0x" });

/**
 * Packs `signers` into the `signatures` argument of `execTransaction`, sorted by owner. A dynamic signature is a
 * 65-byte entry (`r` = owner, `s` = offset of its dynamic part, `v` = 0); its dynamic part, appended after all
 * entries, is the length of `data` as a 32-byte word followed by `data`.
 */
export function encodeSafeSignatures(signers: SafeSigner[]): Hex {
  const sorted = [...signers].sort((a, b) => {
    const [x, y] = [hexToBigInt(a.owner), hexToBigInt(b.owner)];
    return x < y ? -1 : x > y ? 1 : 0;
  });
  if (sorted.some((s, i) => i > 0 && s.owner.toLowerCase() === sorted[i - 1]?.owner.toLowerCase())) {
    throw new Error("duplicate owner");
  }
  const parts: Hex[] = [];
  const dynamic: Hex[] = [];
  let dynamicLength = 0;
  for (const s of sorted) {
    if (s.kind === "static") {
      if (size(s.signature) !== 65) throw new Error("static signature must be 65 bytes");
      parts.push(s.signature);
    } else {
      const offset = sorted.length * 65 + dynamicLength;
      parts.push(concatHex([pad(s.owner.toLowerCase() as Address, { size: 32 }), toHex(offset, { size: 32 }), "0x00"]));
      dynamic.push(toHex(size(s.data), { size: 32 }), s.data);
      dynamicLength += 32 + size(s.data);
    }
  }
  return concatHex([...parts, ...dynamic]);
}

const EXEC_TRANSACTION_ABI = [
  {
    type: "function",
    name: "execTransaction",
    stateMutability: "payable",
    inputs: [
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
      { name: "data", type: "bytes" },
      { name: "operation", type: "uint8" },
      { name: "safeTxGas", type: "uint256" },
      { name: "baseGas", type: "uint256" },
      { name: "gasPrice", type: "uint256" },
      { name: "gasToken", type: "address" },
      { name: "refundReceiver", type: "address" },
      { name: "signatures", type: "bytes" },
    ],
    outputs: [{ name: "success", type: "bool" }],
  },
] as const;

/** Calldata of `Safe.execTransaction`, for a `SENDER` frame targeting the Safe. */
export function execTransactionData(tx: SafeTx, signatures: Hex): Hex {
  const t = withDefaults(tx);
  return encodeFunctionData({
    abi: EXEC_TRANSACTION_ABI,
    functionName: "execTransaction",
    args: [t.to, t.value, t.data, t.operation, t.safeTxGas, t.baseGas, t.gasPrice, t.gasToken, t.refundReceiver, signatures],
  });
}
