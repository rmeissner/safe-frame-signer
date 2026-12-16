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

## `VERIFY` frames, `APPROVE`, `TXPARAM` and `FRAMEPARAM`

`FrameAccount` (`src/FrameAccount.yul`) uses these as follows. Numbers follow the EIP draft and are provisional.

- A `VERIFY` frame (mode `1`) calls its target with `CALLER = ENTRY_POINT` (`0xaa`) as a static call; only
  `APPROVE` may change the transaction's state. If a `VERIFY` frame reverts, the transaction is invalid. The account
  is the target when the frame's target is `null` (the sender).
- `TXPARAM(param)` (`0xb0`) reads a transaction field: `0x08` is the canonical signature hash (it commits to all
  frames with proofs elided), `0x0a` is the index of the current frame.
- `FRAMEPARAM(frameIndex, param)` (`0xb3`, frame index on top of the stack) reads a frame field: `0x02` is the
  mode, `0x06` the allowed scope (`flags & 0x3`).
- `APPROVE(offset, length, scope)` (`0xaa`, offset on top of the stack) exits the frame like `RETURN` and approves
  `scope`: `0x1` payment, `0x2` execution (sender), `0x3` both. The scope must be within the frame's allowed scope.
- All of these, like `HASCLAIM`, halt outside a frame transaction. The account therefore runs them only if
  `CALLER == ENTRY_POINT`, so a regular call or ETH transfer to it never reaches an opcode.

`FrameAccount` is a new contract and not a migration of an existing ECDSA EOA to a `FrameAccount` delegation (EIP-7851
set-delegate, with ECDSA disabled). That migration was rejected: its transaction exposes the ECDSA public key in the
mempool, so a quantum attacker could recover the key and front-run it, which is not post-quantum secure.

## Protocol verifiers

Each is a claim-only address, not a precompile: only a proof frame targeting it invokes the verifier. The addresses are provisional
devnet assignments.

| Verifier               | Address  | `key`              | `proof`                                      |
|------------------------|----------|--------------------|----------------------------------------------|
| `SECP256K1_VERIFIER`   | `0x81a1` | signer address     | `v (1 byte) ‖ r (32) ‖ s (32)`               |
| `P256_VERIFIER`        | `0x81a2` | public key address | `r ‖ s ‖ qx ‖ qy` (32 bytes each); not on hegota-devnet-0 |
| `LEANSPHINCS_VERIFIER` | `0x81a3` | see below          | see below (devnet format differs from the EIP) |

For `SECP256K1_VERIFIER`, `v` is the recovery id in `{0, 1}`, `s` must be low (EIP-2), and the signature is over the
raw 32-byte `msg`, with no EIP-191 prefix. The P-256 key address is `keccak256(qx ‖ qy)[12:]`. Execution gas costs are
3000, 6900 and 13200.

A proof frame is charged its full execution gas limit, whatever the verifier uses, so the limit should be exact. On
top of the verifier's cost, the frame pays the warm access to the verifier address (100). On the devnet a
`SECP256K1_VERIFIER` proof frame with limit 3099 is rejected, and one with 3100 is accepted and charged 3100. The
client uses `SECP256K1_PROOF_GAS_LIMIT = 3100`.

## leanSPHINCS on the devnet

The EIP text describes a 32-byte public key and a 7740-byte signature (leanVM `lean_sphincs` crate, gas 13200). The
devnet (reth `hegota-devnet-0`) does not accept those. It implements the parameter set of
[ethereum/lean-sphincs](https://github.com/ethereum/lean-sphincs) (`leanSPHINCS:n18:h5.5.18:k16a10w16v36T340`), and the
client follows the devnet:

- public key `pk`: 36 bytes, carried in the proof
- claim `key`: `keccak256(pk)`
- signature: 5646 bytes
- signed message: 36 bytes, `msg ‖ 0x00000000` for the 32-byte frame `msg`
- proof frame data: `keccak256(pk) (32) ‖ msg (32) ‖ pk (36) ‖ sig (5646)`, 5746 bytes
- verifier gas 21200, measured; the proof frame gas limit is 21300 including the warm access (21299 is rejected). The
  client uses `LEANSPHINCS_PROOF_GAS_LIMIT = 21300`.

Sources: the lengths, the order and the claim key are documented in the `alloy-eip8141` crate that reth builds with
(`github.com/Rimeeeeee/eips`, rev `9e16adc8`; `LEANSPHINCS_PUBLIC_KEY_LENGTH`, `LEANSPHINCS_SIGNATURE_LENGTH`,
`ProofClaim.key`). The message mapping and the gas cost are measured on the devnet only, not specified: signatures over
`0x00000000 ‖ msg` are rejected, signatures over `msg ‖ 0x00000000` are accepted.

Keys and signatures come from `@kevaundray/lean-pq` `0.23.0-beta.3` (a beta; the stable 0.22.0 still has the EIP's
parameters). The test vector `client/test/vectors/leansphincs.json` was produced by the Python reference and its
signature was accepted on the devnet.
