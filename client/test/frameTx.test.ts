import { describe, expect, it } from "vitest";
import { concatHex, keccak256, recoverAddress, toRlp, type Address, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAddress } from "viem/accounts";
import {
  APPROVE_EXECUTION_AND_PAYMENT,
  FrameMode,
  SECP256K1_VERIFIER,
  computeSigHash,
  computeTxHash,
  parseFrameTx,
  secp256k1ProofFrame,
  serializeFrameTx,
  signCanonicalProof,
  signedProofFrame,
  type Frame,
  type FrameTx,
} from "../src/index.js";

const sender: Address = "0x1111111111111111111111111111111111111111";
const safe: Address = "0x2222222222222222222222222222222222222222";
const key = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex;
const owner = privateKeyToAddress(key);
const msg = keccak256("0x1234");

const baseTx = (frames: FrameTx["frames"]): FrameTx => ({
  chainId: 1337n,
  nonce: 7n,
  sender,
  frames,
  maxFee: 10n,
  maxPriorityFeePerGas: 1n,
  blobVersionedHashes: [],
});

const verify: Frame = {
  mode: FrameMode.VERIFY,
  flags: APPROVE_EXECUTION_AND_PAYMENT,
  target: null,
  gasLimit: 50_000n,
  stateGasLimit: 0n,
  value: 0n,
  data: "0x" as Hex,
};
const exec: Frame = { ...verify, mode: FrameMode.SENDER, flags: 0, target: safe, value: 5n, data: "0xdeadbeef" as Hex };

describe("encoding", () => {
  it("matches a hand-built RLP list, with a null target as the empty string", () => {
    const tx = baseTx([verify, exec]);
    const expected = toRlp([
      "0x0539", // chain_id
      [],
      "0x07",
      sender,
      [
        ["0x01", "0x03", "0x", ["0xc350", "0x"], "0x", "0x"],
        ["0x02", "0x", safe, ["0xc350", "0x"], "0x05", "0xdeadbeef"],
      ],
      ["0x0a", "0x01"],
      [],
    ]);
    expect(serializeFrameTx(tx)).toBe(concatHex(["0x06", expected]));
  });

  it("round-trips, including null targets and zero fields", () => {
    const tx = baseTx([verify, exec, { ...exec, value: 0n, data: "0x" }]);
    expect(parseFrameTx(serializeFrameTx(tx))).toEqual(tx);
  });

  it("rejects other types and non-empty nonce_keys", () => {
    expect(() => parseFrameTx("0x02c0")).toThrow();
    const bad = toRlp(["0x01", ["0x01"], "0x", sender, [], ["0x", "0x"], []]);
    expect(() => parseFrameTx(concatHex(["0x06", bad]))).toThrow("nonce_keys");
  });
});

describe("hashes", () => {
  const proofFrame = secp256k1ProofFrame(owner);
  const tx = baseTx([proofFrame, verify, exec]);

  it("elides only the proof of proof frames, keeping the claim and committing to the length", () => {
    const elided = toRlp([
      "0x0539",
      [],
      "0x07",
      sender,
      [
        ["0x03", "0x", SECP256K1_VERIFIER, ["0x2710", "0x"], "0x", [proofFrame.data.slice(0, 130) as Hex, "0x41"]],
        ["0x01", "0x03", "0x", ["0xc350", "0x"], "0x", "0x"],
        ["0x02", "0x", safe, ["0xc350", "0x"], "0x05", "0xdeadbeef"],
      ],
      ["0x0a", "0x01"],
      [],
    ]);
    expect(computeSigHash(tx)).toBe(keccak256(concatHex(["0x06", elided])));
  });

  it("does not depend on the proof bytes, only on their length", () => {
    const other = baseTx([{ ...proofFrame, data: `${proofFrame.data.slice(0, 130)}${"ab".repeat(65)}` as Hex }, verify, exec]);
    expect(computeSigHash(other)).toBe(computeSigHash(tx));
    const longer = baseTx([{ ...proofFrame, data: `${proofFrame.data}00` }, verify, exec]);
    expect(computeSigHash(longer)).not.toBe(computeSigHash(tx));
  });

  it("computes the tx hash from the sig hash and the proof digests", () => {
    const two = baseTx([proofFrame, { ...proofFrame, data: `${proofFrame.data.slice(0, 130)}${"01".repeat(65)}` as Hex }, exec]);
    const digests = two.frames.slice(0, 2).map((f) => keccak256(`0x${f.data.slice(130)}`));
    const witness = keccak256(concatHex(digests));
    expect(computeTxHash(two)).toBe(keccak256(concatHex(["0x06", toRlp([computeSigHash(two), witness])])));
    expect(computeTxHash(two)).not.toBe(computeTxHash(tx));
  });

  it("uses keccak of the empty string as witness hash without proof frames", () => {
    const t = baseTx([verify, exec]);
    const expected = keccak256(concatHex(["0x06", toRlp([computeSigHash(t), keccak256("0x")])]));
    expect(computeTxHash(t)).toBe(expected);
  });
});

describe("proofs", () => {
  const validProof = (proof: Hex) => {
    const v = Number.parseInt(proof.slice(2, 4), 16);
    const s = BigInt(`0x${proof.slice(68)}`);
    expect(proof.length).toBe(2 + 65 * 2);
    expect([0, 1]).toContain(v);
    expect(s <= 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0n).toBe(true);
    return { v, r: `0x${proof.slice(4, 68)}` as Hex, s: `0x${proof.slice(68)}` as Hex };
  };

  it("signs an explicit msg as v || r || s over the raw digest", async () => {
    const frame = await signedProofFrame(key, msg);
    expect(frame.target).toBe(SECP256K1_VERIFIER);
    expect(frame.data.slice(0, 66).toLowerCase()).toBe(`0x${owner.slice(2).toLowerCase().padStart(64, "0")}`);
    expect(`0x${frame.data.slice(66, 130)}`).toBe(msg);
    const { v, r, s } = validProof(`0x${frame.data.slice(130)}`);
    const signature = concatHex([r, s, v === 0 ? "0x1b" : "0x1c"]);
    expect(await recoverAddress({ hash: msg, signature })).toBe(owner);
  });

  it("fills a canonical proof after computing the sig hash with a placeholder", async () => {
    const relayer = generatePrivateKey();
    const tx = baseTx([secp256k1ProofFrame(privateKeyToAddress(relayer)), verify, exec]);
    const signed = await signCanonicalProof(tx, 0, relayer);
    expect(computeSigHash(signed)).toBe(computeSigHash(tx));
    const { v, r, s } = validProof(`0x${signed.frames[0]!.data.slice(130)}`);
    const signature = concatHex([r, s, v === 0 ? "0x1b" : "0x1c"]);
    expect(await recoverAddress({ hash: computeSigHash(tx), signature })).toBe(privateKeyToAddress(relayer));
    expect(computeTxHash(signed)).not.toBe(computeTxHash(tx));
  });

  it("rejects frames that are not canonical proof frames", async () => {
    const tx = baseTx([await signedProofFrame(key, msg), verify]);
    await expect(signCanonicalProof(tx, 0, key)).rejects.toThrow();
    await expect(signCanonicalProof(tx, 1, key)).rejects.toThrow();
  });
});
