import { type Address, type Hex, type PublicClient, hexToBigInt } from "viem";
import { serializeFrameTx } from "./encode.js";
import type { FrameTx } from "./frameTx.js";

type Requester = Pick<PublicClient, "request">;

/** Receipt as returned by the node. viem's formatter does not know type `0x06`, so only a few fields are parsed. */
export interface FrameTxReceipt {
  status: "success" | "reverted";
  blockNumber: bigint;
  gasUsed: bigint;
  /** The node's receipt, unparsed. */
  raw: Record<string, unknown>;
}

/** Sends a frame transaction (or its serialization) with `eth_sendRawTransaction`. Returns the transaction hash. */
export async function sendFrameTx(client: Requester, tx: FrameTx | Hex): Promise<Hex> {
  const raw = typeof tx === "string" ? tx : serializeFrameTx(tx);
  return (await client.request({ method: "eth_sendRawTransaction", params: [raw] })) as Hex;
}

/** Polls `eth_getTransactionReceipt` until the transaction is mined. Throws on timeout. */
export async function waitForFrameTxReceipt(
  client: Requester,
  hash: Hex,
  { timeoutMs = 60_000, pollIntervalMs = 500 }: { timeoutMs?: number; pollIntervalMs?: number } = {},
): Promise<FrameTxReceipt> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const raw = (await client.request({ method: "eth_getTransactionReceipt", params: [hash] })) as Record<
      string,
      string
    > | null;
    if (raw) {
      return {
        status: raw.status === "0x1" ? "success" : "reverted",
        blockNumber: hexToBigInt(raw.blockNumber as Hex),
        gasUsed: hexToBigInt(raw.gasUsed as Hex),
        raw,
      };
    }
    if (Date.now() >= deadline) throw new Error(`timed out waiting for the receipt of ${hash}`);
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }
}

/** Next nonce of `address`, including pending transactions. */
export async function getSenderNonce(client: Requester, address: Address): Promise<bigint> {
  const nonce = await client.request({ method: "eth_getTransactionCount", params: [address, "pending"] });
  return hexToBigInt(nonce as Hex);
}
