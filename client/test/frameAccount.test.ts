import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { decodeFunctionData, getAddress, type Address, type Hex } from "viem";
import { privateKeyToAddress } from "viem/accounts";
import {
  APPROVE_EXECUTION,
  APPROVE_PAYMENT,
  FRAME_ACCOUNT_VERIFY_GAS_LIMIT,
  FrameMode,
  SECP256K1_VERIFIER,
  computeSigHash,
  deployFrameAccountData,
  deployFrameAccountFrame,
  frameAccountAddress,
  frameAccountFactoryAbi,
  frameAccountVerifyFrame,
  parseFrameTx,
  secp256k1ProofFrame,
  serializeFrameTx,
  signCanonicalProof,
  type FrameTx,
} from "../src/index.js";

// The creation code is read from the generated contract (CI keeps it in sync with the Yul), so the test does not
// carry a copy. The expected addresses were produced by `FrameAccountFactory.predict` in Foundry (forge 1.10.1) with
// the factory etched at the address below.
const source = readFileSync(new URL("../../src/generated/FrameAccountCode.sol", import.meta.url), "utf8");
const creationCode = `0x${/hex"([0-9a-f]+)"/.exec(source)?.[1]}` as Hex;
const factory: Address = "0x4e59b44847b379578588920cA78FbF26c0B4956C";
const vectors = [
  { verifier: SECP256K1_VERIFIER, key: `0x${"abcdef".padStart(64, "0")}` as Hex, account: "0xbBC0654AC94fc5102B92793A8288b585a41C0F8B" },
  { verifier: "0x0000000000000000000000000000000000001234", key: `0x${"1".padStart(64, "0")}` as Hex, account: "0xB5E58193193F73B19f7b5e8dd9a60e68D81aa2d5" },
] as const;

const privateKey = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex;
const owner = privateKeyToAddress(privateKey).toLowerCase() as Address;

describe("frameAccountAddress", () => {
  it.each(vectors)("matches FrameAccountFactory.predict for $verifier", ({ verifier, key, account }) => {
    expect(frameAccountAddress(factory, creationCode, verifier, key)).toBe(account);
  });
});

describe("frames", () => {
  it("builds the VERIFY frame with the sender as target", () => {
    expect(frameAccountVerifyFrame()).toEqual({
      mode: FrameMode.VERIFY,
      flags: 3,
      target: null,
      gasLimit: FRAME_ACCOUNT_VERIFY_GAS_LIMIT,
      stateGasLimit: 0n,
      value: 0n,
      data: "0x",
    });
    expect(frameAccountVerifyFrame(APPROVE_PAYMENT).flags).toBe(1);
    expect(frameAccountVerifyFrame(APPROVE_EXECUTION).flags).toBe(2);
  });

  it.each([0, 4, 7, -1])("rejects the scope %i", (scope) => {
    expect(() => frameAccountVerifyFrame(scope)).toThrow("invalid approve scope");
  });

  it("builds the deploy frame as a DEFAULT call of the factory", () => {
    const { verifier, key } = vectors[0];
    const frame = deployFrameAccountFrame(factory, verifier, key, 1n, 2n);
    expect(frame).toMatchObject({ mode: FrameMode.DEFAULT, flags: 0, target: factory, gasLimit: 1n, stateGasLimit: 2n, value: 0n });
    expect(decodeFunctionData({ abi: frameAccountFactoryAbi, data: frame.data })).toEqual({
      functionName: "deploy",
      args: [getAddress(verifier), key],
    });
    expect(frame.data).toBe(deployFrameAccountData(verifier, key));
  });
});

describe("frame transaction with the account as sender", () => {
  const { verifier } = vectors[0];
  const account = vectors[0].account.toLowerCase() as Address;
  const recipient: Address = "0x3333333333333333333333333333333333333333";
  const tx: FrameTx = {
    chainId: 1337n,
    nonce: 0n,
    sender: account,
    frames: [
      secp256k1ProofFrame(owner),
      frameAccountVerifyFrame(),
      { mode: FrameMode.SENDER, flags: 0, target: recipient, gasLimit: 50_000n, stateGasLimit: 0n, value: 5n, data: "0x" },
    ],
    maxFee: 10n,
    maxPriorityFeePerGas: 1n,
    blobVersionedHashes: [],
  };

  it("round-trips through encode and decode", () => {
    expect(verifier).toBe(SECP256K1_VERIFIER);
    expect(parseFrameTx(serializeFrameTx(tx))).toEqual(tx);
  });

  it("signs the canonical proof without changing the signature hash", async () => {
    const hash = computeSigHash(tx);
    const signed = await signCanonicalProof(tx, 0, privateKey);
    expect(signed.frames[0]?.data).not.toBe(tx.frames[0]?.data);
    expect(computeSigHash(signed)).toBe(hash);
    expect(parseFrameTx(serializeFrameTx(signed))).toEqual(signed);
  });
});
