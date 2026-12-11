import { type Address, type Hex, concatHex, keccak256, pad, size, toHex } from "viem";
import { privateKeyToAddress, sign } from "viem/accounts";
import { FrameMode, LEANSPHINCS_VERIFIER, SECP256K1_VERIFIER, type Frame, type FrameTx } from "./frameTx.js";
import { computeSigHash } from "./hash.js";

const ZERO32: Hex = pad("0x", { size: 32 });
export const SECP256K1_PROOF_LENGTH = 65;

/**
 * Execution gas limit of a `SECP256K1_VERIFIER` proof frame. A proof frame is charged its full limit (EIP-8141), so
 * it is set to exactly what the frame needs: the verifier's fixed cost (3000) plus the warm access to the verifier
 * address (100). Measured on the devnet: 3099 is rejected, 3100 is accepted and charged 3100.
 */
export const SECP256K1_PROOF_GAS_LIMIT = 3_100n;

/** Zero-filled proof of the right length, to make the length known before signing. */
export const placeholderProof = (): Hex => pad("0x", { size: SECP256K1_PROOF_LENGTH });

/** Signs the raw 32-byte `msg` (no EIP-191 prefix). Returns `v || r || s`, `v` in {0, 1}, low-s. */
export async function signSecp256k1Proof(privateKey: Hex, msg: Hex): Promise<Hex> {
  const { r, s, yParity } = await sign({ hash: msg, privateKey });
  return concatHex([toHex(yParity ?? 0, { size: 1 }), r, s]);
}

/** Proof frame for `key` over `msg`. A zero `msg` stands for the canonical signature hash. */
export function secp256k1ProofFrame(key: Address, msg: Hex = ZERO32, proof: Hex = placeholderProof()): Frame {
  return {
    mode: FrameMode.PROOF,
    flags: 0,
    target: SECP256K1_VERIFIER,
    gasLimit: SECP256K1_PROOF_GAS_LIMIT,
    stateGasLimit: 0n,
    value: 0n,
    data: concatHex([pad(key, { size: 32 }), msg, proof]),
  };
}

/** Proof frame signed by `privateKey` over an explicit `msg`. */
export async function signedProofFrame(privateKey: Hex, msg: Hex): Promise<Frame> {
  return secp256k1ProofFrame(privateKeyToAddress(privateKey), msg, await signSecp256k1Proof(privateKey, msg));
}

/**
 * Fills the proof of frame `index`, which must be a canonical-hash proof frame (zero `msg`), with a signature
 * of the signature hash. The hash elides proofs, so the placeholder only needs the right length.
 */
export async function signCanonicalProof(tx: FrameTx, index: number, privateKey: Hex): Promise<FrameTx> {
  const frame = tx.frames[index];
  if (frame?.mode !== FrameMode.PROOF || frame.data.slice(66, 130) !== ZERO32.slice(2)) {
    throw new Error("not a canonical-hash proof frame");
  }
  const proof = await signSecp256k1Proof(privateKey, computeSigHash(tx));
  const data = concatHex([`0x${frame.data.slice(2, 130)}`, proof]);
  return { ...tx, frames: tx.frames.map((f, i) => (i === index ? { ...f, data } : f)) };
}

export const LEANSPHINCS_PUBLIC_KEY_LENGTH = 36;
export const LEANSPHINCS_SIGNATURE_LENGTH = 5_646;

/**
 * Execution gas limit of a `LEANSPHINCS_VERIFIER` proof frame: the verifier's cost on the devnet (21200) plus the warm
 * access to the verifier address (100). Measured on the devnet: 21299 is rejected, 21300 is accepted.
 */
export const LEANSPHINCS_PROOF_GAS_LIMIT = 21_300n;

/** Claim key of a leanSPHINCS public key (devnet format): `keccak256(pk)`. */
export function leanSphincsKey(pk: Hex): Hex {
  if (size(pk) !== LEANSPHINCS_PUBLIC_KEY_LENGTH) throw new Error("invalid leanSPHINCS public key length");
  return keccak256(pk);
}

/** The 36-byte message the devnet verifier checks for a 32-byte frame `msg`: `msg ‖ 0x00000000`. */
export function leanSphincsMessage(msg: Hex): Hex {
  if (size(msg) !== 32) throw new Error("invalid msg length");
  return concatHex([msg, "0x00000000"]);
}

/**
 * Proof frame for the leanSPHINCS public key `pk` over `msg` (zero stands for the canonical signature hash).
 * Frame data: `keccak256(pk) ‖ msg ‖ pk ‖ sig`.
 */
export function leanSphincsProofFrame(pk: Hex, sig: Hex, msg: Hex = ZERO32): Frame {
  if (size(sig) !== LEANSPHINCS_SIGNATURE_LENGTH) throw new Error("invalid leanSPHINCS signature length");
  if (size(msg) !== 32) throw new Error("invalid msg length");
  return {
    mode: FrameMode.PROOF,
    flags: 0,
    target: LEANSPHINCS_VERIFIER,
    gasLimit: LEANSPHINCS_PROOF_GAS_LIMIT,
    stateGasLimit: 0n,
    value: 0n,
    data: concatHex([leanSphincsKey(pk), msg, pk, sig]),
  };
}
