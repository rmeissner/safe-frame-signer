import { type Hex, concatHex, fromRlp, hexToBigInt, toHex, toRlp } from "viem";
import { FRAME_TX_TYPE, FrameMode, type Frame, type FrameTx } from "./frameTx.js";

type Rlp = Hex | Rlp[];

const num = (n: bigint | number): Hex => (BigInt(n) === 0n ? "0x" : toHex(n));
const big = (h: Rlp): bigint => (h === "0x" ? 0n : hexToBigInt(h as Hex));

/** RLP payload of a frame transaction. Proof frames are optionally elided to `[claim, len(proof)]`. */
export function frameTxPayload(tx: FrameTx, elideProofs = false): Hex {
  const frames = tx.frames.map((f): Rlp => {
    const data: Rlp =
      elideProofs && f.mode === FrameMode.PROOF
        ? [`0x${f.data.slice(2, 130)}`, num((f.data.length - 130) / 2)]
        : f.data;
    return [num(f.mode), num(f.flags), f.target ?? "0x", [num(f.gasLimit), num(f.stateGasLimit)], num(f.value), data];
  });
  return toRlp([
    num(tx.chainId),
    [], // nonce_keys, reserved
    num(tx.nonce),
    tx.sender,
    frames,
    [num(tx.maxFee), num(tx.maxPriorityFeePerGas)],
    tx.blobVersionedHashes,
  ]);
}

/** EIP-2718 envelope: `0x06 || rlp(payload)`. */
export const serializeFrameTx = (tx: FrameTx): Hex =>
  concatHex([toHex(FRAME_TX_TYPE, { size: 1 }), frameTxPayload(tx)]);

/** Inverse of `serializeFrameTx`. */
export function parseFrameTx(raw: Hex): FrameTx {
  if (raw.slice(0, 4) !== "0x06") throw new Error("not a frame transaction");
  const [chainId, keys, nonce, sender, frames, fees, blobs] = fromRlp(`0x${raw.slice(4)}`, "hex") as [
    Hex,
    Rlp[],
    Hex,
    Hex,
    Hex[][],
    Hex[],
    Hex[],
  ];
  if (keys.length !== 0) throw new Error("nonce_keys must be empty");
  return {
    chainId: big(chainId),
    nonce: big(nonce),
    sender,
    frames: frames.map(
      ([mode, flags, target, limits, value, data]): Frame => ({
        mode: Number(big(mode as Hex)),
        flags: Number(big(flags as Hex)),
        target: target === "0x" ? null : (target as Hex),
        gasLimit: big((limits as unknown as Hex[])[0] as Hex),
        stateGasLimit: big((limits as unknown as Hex[])[1] as Hex),
        value: big(value as Hex),
        data: data as Hex,
      }),
    ),
    maxFee: big(fees[0] as Hex),
    maxPriorityFeePerGas: big(fees[1] as Hex),
    blobVersionedHashes: blobs,
  };
}
