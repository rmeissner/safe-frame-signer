import { type Hex, concatHex, keccak256, toHex, toRlp } from "viem";
import { FRAME_TX_TYPE, FrameMode, type FrameTx } from "./frameTx.js";
import { frameTxPayload } from "./encode.js";

const typeByte = toHex(FRAME_TX_TYPE, { size: 1 });

/** Canonical signature hash: `keccak(0x06 || rlp(tx))` with proofs elided to their length. */
export const computeSigHash = (tx: FrameTx): Hex => keccak256(concatHex([typeByte, frameTxPayload(tx, true)]));

/** Identifying hash: `keccak(0x06 || rlp([sig_hash, witness_hash]))`. */
export function computeTxHash(tx: FrameTx): Hex {
  const digests = tx.frames.filter((f) => f.mode === FrameMode.PROOF).map((f) => keccak256(`0x${f.data.slice(130)}`));
  const witnessHash = keccak256(concatHex(digests));
  return keccak256(concatHex([typeByte, toRlp([computeSigHash(tx), witnessHash])]));
}
