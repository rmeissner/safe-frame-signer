import { describe, expect, it } from "vitest";
import { concatHex, hexToBytes, keccak256, size, type Hex } from "viem";
import { sphincsVerify } from "@kevaundray/lean-pq";
import {
  FrameMode,
  LEANSPHINCS_PROOF_GAS_LIMIT,
  LEANSPHINCS_VERIFIER,
  leanSphincsKey,
  leanSphincsMessage,
  leanSphincsProofFrame,
  leanSphincsSigner,
  parseFrameTx,
  serializeFrameTx,
  signLeanSphincsProof,
  type FrameTx,
} from "../src/index.js";
import vector from "./vectors/leansphincs.json" with { type: "json" };

const seed = vector.seed as Hex;
const pk = vector.publicKey as Hex;
const msg = vector.msg as Hex;
const signature = vector.signature as Hex;
const zero32 = `0x${"00".repeat(32)}` as Hex;

const verifies = (m: Hex, sig: Hex) => {
  try {
    sphincsVerify(Buffer.from(hexToBytes(pk)), Buffer.from(hexToBytes(m)), Buffer.from(hexToBytes(sig)));
    return true;
  } catch {
    return false;
  }
};

describe("leanSPHINCS proof frame", () => {
  it("has the devnet layout", () => {
    const frame = leanSphincsProofFrame(pk, signature, msg);
    expect(frame.mode).toBe(FrameMode.PROOF);
    expect(frame.target).toBe(LEANSPHINCS_VERIFIER);
    expect(frame.gasLimit).toBe(21_300n);
    expect(size(frame.data)).toBe(5746);
    expect(frame.data).toBe(concatHex([keccak256(pk), msg, pk, signature]));
  });

  it("defaults msg to zero", () => {
    expect(leanSphincsProofFrame(pk, signature).data.slice(66, 130)).toBe("00".repeat(32));
  });

  it("checks lengths", () => {
    expect(() => leanSphincsProofFrame("0x1234", signature)).toThrow("public key");
    expect(() => leanSphincsProofFrame(pk, "0x1234")).toThrow("signature");
    expect(() => leanSphincsProofFrame(pk, signature, "0x1234")).toThrow("msg");
  });

  it("maps msg to msg || 0x00000000", () => {
    expect(leanSphincsMessage(msg)).toBe(`${msg}00000000`);
    expect(() => leanSphincsMessage("0x1234")).toThrow("msg");
  });

  it("has the key keccak256(pk)", () => {
    expect(leanSphincsKey(pk)).toBe(keccak256(pk));
  });

  it("keeps the gas limit constant", () => {
    expect(LEANSPHINCS_PROOF_GAS_LIMIT).toBe(21_300n);
  });

  it("round-trips in a frame transaction", () => {
    const tx: FrameTx = {
      chainId: 1337n,
      nonce: 1n,
      sender: "0x1111111111111111111111111111111111111111",
      frames: [leanSphincsProofFrame(pk, signature, msg)],
      maxFee: 10n,
      maxPriorityFeePerGas: 1n,
      blobVersionedHashes: [],
    };
    expect(parseFrameTx(serializeFrameTx(tx))).toEqual(tx);
  });
});

describe("leanSPHINCS signer", () => {
  it("reproduces the reference vector", async () => {
    const signer = await leanSphincsSigner(seed);
    expect(signer.publicKey).toBe(pk);
    expect(signer.key).toBe(keccak256(pk));
    expect(await signer.sign(msg)).toBe(signature);
    const frame = await signLeanSphincsProof(signer, msg);
    expect(frame).toEqual(leanSphincsProofFrame(pk, signature, msg));
  });

  it("generates a random key without a seed", async () => {
    const signer = await leanSphincsSigner();
    expect(size(signer.publicKey)).toBe(36);
    expect(signer.publicKey).not.toBe(pk);
  });

  it("verifies the vector and rejects the wrong mapping and a flipped byte", () => {
    expect(verifies(leanSphincsMessage(msg), signature)).toBe(true);
    expect(verifies(leanSphincsMessage(msg), vector.wrongMappingSignature as Hex)).toBe(false);
    expect(verifies(concatHex(["0x00000000", msg]), vector.wrongMappingSignature as Hex)).toBe(true);
    const flipped = `${signature.slice(0, 100)}${signature[100] === "0" ? "1" : "0"}${signature.slice(101)}` as Hex;
    expect(verifies(leanSphincsMessage(msg), flipped)).toBe(false);
  });

  it("uses a zero msg as is", async () => {
    const signer = await leanSphincsSigner(seed);
    const frame = await signLeanSphincsProof(signer, zero32);
    expect(frame.data.slice(66, 130)).toBe("00".repeat(32));
  });
});
