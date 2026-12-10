import type { Address, Hex } from "viem";

// EIP-8141 constants. The verifier addresses are provisional devnet assignments.
export const FRAME_TX_TYPE = 0x06;
export const ENTRY_POINT: Address = "0x00000000000000000000000000000000000000aa";

export const FrameMode = { DEFAULT: 0, VERIFY: 1, SENDER: 2, PROOF: 3 } as const;

export const APPROVE_PAYMENT = 0x1;
export const APPROVE_EXECUTION = 0x2;
export const APPROVE_EXECUTION_AND_PAYMENT = 0x3;
export const ATOMIC_BATCH_FLAG = 0x4;

export const SECP256K1_VERIFIER: Address = "0x00000000000000000000000000000000000081a1";
export const P256_VERIFIER: Address = "0x00000000000000000000000000000000000081a2";
export const LEANSPHINCS_VERIFIER: Address = "0x00000000000000000000000000000000000081a3";

export interface Frame {
  mode: number;
  flags: number;
  /** `null` encodes as the empty string and resolves to the transaction sender. */
  target: Address | null;
  /** `limits.execution` */
  gasLimit: bigint;
  /** `limits.state` */
  stateGasLimit: bigint;
  value: bigint;
  data: Hex;
}

export interface FrameTx {
  chainId: bigint;
  nonce: bigint;
  sender: Address;
  frames: Frame[];
  maxFee: bigint;
  maxPriorityFeePerGas: bigint;
  blobVersionedHashes: Hex[];
}
