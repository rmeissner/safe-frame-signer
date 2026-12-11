# Frame transactions (EIP-8141) notes

Short notes on the parts of [EIP-8141](https://eips.ethereum.org/EIPS/eip-8141) this project uses. The EIP is a draft
and changes; the specification is authoritative.

## Proof frames

A frame with mode `PROOF` (`3`) asserts a claim `(verifier, key, msg)`: the verifier, which is the frame's target,
attests that `key` authorizes `msg`. The frame's `data` is:

```
data = key (32 bytes) || msg (32 bytes) || proof
```

- An address `key` is left-padded to 32 bytes.
- A zero `msg` stands for the canonical signature hash of the transaction (`compute_sig_hash(tx)`). Use it to sign the
  frame transaction itself, for example for the relayer's approval. Any other `msg` is checked as given.
- `flags`, `value` and state limit of a proof frame are zero.
- Proof frames come first in the frame list, so every claim is verified before any other frame runs. A transaction is
  valid only if all claims hold.
- The canonical signature hash elides each proof: `data` becomes `[claim, len(proof)]`, so a signer must know the
  proof length up front.
- Frames cannot read the `data` of a proof frame. Only the verifier receives the proof.

## `HASCLAIM` (`0xb4`)

`HASCLAIM(verifier, key, msg)` pushes `1` if some proof frame proves that claim, otherwise `0`. It costs 3 gas.
Operands are listed from the top of the stack: `verifier` is on top, then `key`, then `msg`. The result depends only
on the set of claims, not on their order or count. A `1` means the verifier accepted a proof, so only pass a verifier
you trust. Outside a frame transaction the instruction is not available.

## Protocol verifiers

Each is a claim-only address, not a precompile: only a proof frame targeting it invokes the verifier. The addresses are provisional
devnet assignments.

| Verifier               | Address  | `key`              | `proof`                                      |
|------------------------|----------|--------------------|----------------------------------------------|
| `SECP256K1_VERIFIER`   | `0x81a1` | signer address     | `v (1 byte) ‖ r (32) ‖ s (32)`               |
| `P256_VERIFIER`        | `0x81a2` | public key address | `r ‖ s ‖ qx ‖ qy` (32 bytes each)            |
| `LEANSPHINCS_VERIFIER` | `0x81a3` | public key `pk`    | signature (7740 bytes)                       |

For `SECP256K1_VERIFIER`, `v` is the recovery id in `{0, 1}`, `s` must be low (EIP-2), and the signature is over the
raw 32-byte `msg`, with no EIP-191 prefix. The P-256 key address is `keccak256(qx ‖ qy)[12:]`. Execution gas costs are
3000, 6900 and 13200.

A proof frame is charged its full execution gas limit, whatever the verifier uses, so the limit should be exact. On
top of the verifier's cost, the frame pays the warm access to the verifier address (100). On the devnet a
`SECP256K1_VERIFIER` proof frame with limit 3099 is rejected, and one with 3100 is accepted and charged 3100. The
client uses `SECP256K1_PROOF_GAS_LIMIT = 3100`.
