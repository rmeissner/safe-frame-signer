import { describe, expect, it, vi } from "vitest";
import {
  type Address,
  type Hex,
  concatHex,
  decodeFunctionData,
  encodeAbiParameters,
  keccak256,
  parseAbiParameters,
  toBytes,
  toHex,
} from "viem";
import {
  FrameMode,
  encodeSafeSignatures,
  frameSigner,
  execTransactionData,
  getSenderNonce,
  safeTxHash,
  sendFrameTx,
  serializeFrameTx,
  waitForFrameTxReceipt,
  type FrameTx,
  type SafeTx,
} from "../src/index.js";

const safe: Address = "0x2222222222222222222222222222222222222222";
const lo: Address = "0x00000000000000000000000000000000000000aa";
const hi: Address = "0xFfffffffffffffffffffffffffffffffffffff01";
const ecdsaSig = concatHex(["0x11".padEnd(66, "1") as Hex, "0x22".padEnd(66, "2") as Hex, "0x1c"]);

const tx: FrameTx = {
  chainId: 1337n,
  nonce: 1n,
  sender: lo,
  frames: [{ mode: FrameMode.SENDER, flags: 0, target: safe, gasLimit: 1n, stateGasLimit: 0n, value: 0n, data: "0x" }],
  maxFee: 1n,
  maxPriorityFeePerGas: 1n,
  blobVersionedHashes: [],
};

describe("sending", () => {
  it("sends the serialized transaction, from an object or from bytes", async () => {
    const request = vi.fn().mockResolvedValue("0xabcd");
    expect(await sendFrameTx({ request } as never, tx)).toBe("0xabcd");
    await sendFrameTx({ request } as never, "0x06c0");
    expect(request).toHaveBeenNthCalledWith(1, { method: "eth_sendRawTransaction", params: [serializeFrameTx(tx)] });
    expect(request).toHaveBeenNthCalledWith(2, { method: "eth_sendRawTransaction", params: ["0x06c0"] });
  });

  it("polls until the receipt appears and keeps the raw receipt", async () => {
    const receipt = { status: "0x1", blockNumber: "0x10", gasUsed: "0x5208", type: "0x6", logs: [] };
    const request = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(receipt);
    const result = await waitForFrameTxReceipt({ request } as never, "0x01", { pollIntervalMs: 1 });
    expect(result).toEqual({ status: "success", blockNumber: 16n, gasUsed: 21000n, raw: receipt });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("reports a reverted status and times out", async () => {
    const reverted = { status: "0x0", blockNumber: "0x1", gasUsed: "0x1" };
    const ok = vi.fn().mockResolvedValue(reverted);
    expect((await waitForFrameTxReceipt({ request: ok } as never, "0x01")).status).toBe("reverted");
    const never = vi.fn().mockResolvedValue(null);
    await expect(
      waitForFrameTxReceipt({ request: never } as never, "0x01", { timeoutMs: 20, pollIntervalMs: 5 }),
    ).rejects.toThrow("timed out");
  });

  it("reads the pending nonce", async () => {
    const request = vi.fn().mockResolvedValue("0x2a");
    expect(await getSenderNonce({ request } as never, lo)).toBe(42n);
    expect(request).toHaveBeenCalledWith({ method: "eth_getTransactionCount", params: [lo, "pending"] });
  });
});

describe("Safe helpers", () => {
  const safeTx: SafeTx = { to: lo, value: 5n, data: "0xdeadbeef", nonce: 3n };

  it("hashes like Safe.getTransactionHash (manual EIP-712)", () => {
    // Same type strings as Safe.sol (v1.5.0).
    const domainTypehash = keccak256(toBytes("EIP712Domain(uint256 chainId,address verifyingContract)"));
    const safeTxTypehash = keccak256(
      toBytes(
        "SafeTx(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 nonce)",
      ),
    );
    expect(domainTypehash).toBe("0x47e79534a245952e8b16893a336b85a3d9ea9fa8c573f3d803afb92a79469218");
    expect(safeTxTypehash).toBe("0xbb8310d486368db6bd6f849402fdd73ad53d316b5a4b2644ad6efe0f941286d8");
    const domain = keccak256(
      encodeAbiParameters(parseAbiParameters("bytes32, uint256, address"), [domainTypehash, 1337n, safe]),
    );
    const zero = "0x0000000000000000000000000000000000000000";
    const struct = keccak256(
      encodeAbiParameters(
        parseAbiParameters("bytes32, address, uint256, bytes32, uint8, uint256, uint256, uint256, address, address, uint256"),
        [safeTxTypehash, lo, 5n, keccak256("0xdeadbeef"), 0, 0n, 0n, 0n, zero, zero, 3n],
      ),
    );
    const expected = keccak256(concatHex(["0x1901", domain, struct]));
    expect(safeTxHash({ chainId: 1337n, safe, tx: safeTx })).toBe(expected);
  });

  it("encodes signatures sorted by owner, with the dynamic parts after all entries", () => {
    const sigs = encodeSafeSignatures([
      frameSigner(hi),
      { kind: "static", owner: lo, signature: ecdsaSig },
      frameSigner("0x1000000000000000000000000000000000000001"),
    ]);
    const word = (n: number) => toHex(n, { size: 32 }).slice(2);
    const pad32 = (a: Address) => a.slice(2).toLowerCase().padStart(64, "0");
    expect(sigs).toBe(
      `0x${ecdsaSig.slice(2)}` + // lo: 65 bytes ECDSA
        `${pad32("0x1000000000000000000000000000000000000001")}${word(3 * 65)}00` +
        `${pad32(hi)}${word(3 * 65 + 32)}00` +
        word(0) +
        word(0),
    );
    expect(sigs.length).toBe(2 + 2 * (3 * 65 + 64));
  });

  it("appends the data of a dynamic signature after its length", () => {
    const mid: Address = "0x1000000000000000000000000000000000000001";
    const sigs = encodeSafeSignatures([{ kind: "dynamic", owner: hi, data: "0xc0ffee" }, frameSigner(mid)]);
    const word = (n: number) => toHex(n, { size: 32 }).slice(2);
    const pad32 = (a: Address) => a.slice(2).toLowerCase().padStart(64, "0");
    expect(sigs).toBe(`0x${pad32(mid)}${word(130)}00${pad32(hi)}${word(162)}00${word(0)}${word(3)}c0ffee`);
  });

  it("rejects duplicate owners and malformed static signatures", () => {
    expect(() =>
      encodeSafeSignatures([
        frameSigner(lo),
        frameSigner(lo.toUpperCase().replace("0X", "0x") as Address),
      ]),
    ).toThrow("duplicate");
    expect(() => encodeSafeSignatures([{ kind: "static", owner: lo, signature: "0x1234" }])).toThrow("65 bytes");
  });

  it("encodes execTransaction calldata", () => {
    const signatures = encodeSafeSignatures([frameSigner(lo)]);
    const { functionName, args } = decodeFunctionData({
      abi: [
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
      ],
      data: execTransactionData(safeTx, signatures),
    });
    expect(functionName).toBe("execTransaction");
    expect(args?.[0]).toBe("0x00000000000000000000000000000000000000AA");
    expect(args?.[1]).toBe(5n);
    expect(args?.[2]).toBe("0xdeadbeef");
    expect(args?.[9]).toBe(signatures);
  });
});
