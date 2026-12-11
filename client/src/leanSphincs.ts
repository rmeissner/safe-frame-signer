import { type Hex, bytesToHex, hexToBytes, keccak256, size } from "viem";
import { createRequire } from "node:module";
import type { Frame } from "./frameTx.js";
import { leanSphincsMessage, leanSphincsProofFrame } from "./proof.js";

// The package is CommonJS (a napi addon behind a facade), whose named exports Node's ESM loader cannot detect.
const { SphincsSecretKey } = createRequire(import.meta.url)("@kevaundray/lean-pq") as typeof import("@kevaundray/lean-pq");

export type LeanSphincsSigner = {
  publicKey: Hex;
  /** Claim key: `keccak256(publicKey)`. */
  key: Hex;
  /** Signs the 32-byte frame `msg`; the devnet message mapping is applied. */
  sign: (msg: Hex) => Promise<Hex>;
};

/** leanSPHINCS signer on `@kevaundray/lean-pq`. Uses a random seed unless `seed` (32 bytes) is given. */
export async function leanSphincsSigner(seed?: Hex): Promise<LeanSphincsSigner> {
  if (seed !== undefined && size(seed) !== 32) throw new Error("invalid seed length");
  const sk = seed === undefined ? await SphincsSecretKey.generate() : await SphincsSecretKey.fromSeed(Buffer.from(hexToBytes(seed)));
  const publicKey = bytesToHex(sk.publicKey);
  return {
    publicKey,
    key: keccak256(publicKey),
    sign: async (msg) => bytesToHex(await sk.sign(Buffer.from(hexToBytes(leanSphincsMessage(msg))))),
  };
}

/** Complete proof frame of `signer` over `msg`. */
export async function signLeanSphincsProof(signer: LeanSphincsSigner, msg: Hex): Promise<Frame> {
  return leanSphincsProofFrame(signer.publicKey, await signer.sign(msg), msg);
}
