# Plan: leanSPHINCS proof frames, end-to-end test and benchmark

Component: `client/` (TypeScript client, scripts and tests), `docs/`.

PR strategy: stacked

---

## Overview

So far the project only uses the secp256k1 verifier (`0x81a1`). This epic adds the post-quantum
`LEANSPHINCS_VERIFIER` (`0x81a3`):

- the client builds and signs leanSPHINCS proof frames
- a `FrameSigner` with a leanSPHINCS key owns a Safe and executes a transaction on the devnet
- the benchmark compares that Safe with the secp256k1 variants in `docs/gas.md`

The comparison is protocol only. The EVM verifier
[`LeanSphincs.sol`](https://github.com/ethereum/lean-sphincs/blob/main/evm/src/LeanSphincs.sol) is not built or
deployed here: its gas is quoted from that repository's `evm/gas.json`.

Steps (one PR each, stacked):

1. **Proof frames and signing**: `leanSphincsProofFrame`, constants and a signer based on
   `@kevaundray/lean-pq` in the client. Unit tests check it against a test vector from the Python reference.
2. **End-to-end flow**: a Safe owned by a leanSPHINCS `FrameSigner` executes a transfer on the devnet, with negative
   cases.
3. **Benchmark**: variant D (leanSPHINCS `FrameSigner`) in `client/scripts/benchmark.ts` and `docs/gas.md`, with the
   `LeanSphincs.sol` numbers quoted.
4. **Cleanup**: remove this epic file.

---

## Architecture Decision

### Devnet format, not the EIP text

The devnet (reth `hegota-devnet-0`) does not implement the leanSPHINCS parameters in the EIP text. It implements
the parameter set of [ethereum/lean-sphincs](https://github.com/ethereum/lean-sphincs), the same one
`LeanSphincs.sol` verifies:

|                       | EIP-8141 text (leanVM `lean_sphincs` crate) | Devnet (measured)                                 |
|-----------------------|---------------------------------------------|---------------------------------------------------|
| Public key            | 32 bytes                                    | 36 bytes, carried in the proof                    |
| Claim key             | the public key                              | `keccak256(pk)`                                   |
| Signature             | 7740 bytes                                  | 5646 bytes                                        |
| Signed message        | 32 bytes                                    | 36 bytes: `msg ‖ 0x00000000`                      |
| Verifier gas          | 13200                                       | 21200 (proof frame gas limit 21300 incl. warm access) |
| Parameter set         | not checked                                 | `leanSPHINCS:n18:h5.5.18:k16a10w16v36T340`        |

The client follows the devnet, because that is where the end-to-end flow and benchmark run. The proof frame data is

```text
keccak256(pk) (32) ‖ msg (32) ‖ pk (36) ‖ sig (5646)      = 5746 bytes
```

The signature signs `msg ‖ 0x00000000`. When `msg` is zero, it is the canonical signature hash, as for secp256k1.

**Sources:**

- The lengths, the order and the claim key are documented in the `alloy-eip8141` crate that reth builds with
  (`github.com/Rimeeeeee/eips`, rev `9e16adc8`):
  - `LEANSPHINCS_PUBLIC_KEY_LENGTH = 36`
  - `LEANSPHINCS_SIGNATURE_LENGTH = 5_646`
  - the public key is "carried before the signature in the proof"
  - `ProofClaim.key` "For leanSPHINCS this is `keccak256(public_key)`"
- The 32 → 36 byte message mapping and the gas cost were only measured on the devnet; see "Open Questions".
- Signatures from the leanVM crate at the EIP's commit (7740 bytes) are rejected by the devnet at any gas limit.

### Signer: `@kevaundray/lean-pq`

Keys and signatures come from [`@kevaundray/lean-pq`](https://www.npmjs.com/package/@kevaundray/lean-pq), the Node
bindings of leanVM. They are published from `leanEthereum/leanVM` with npm provenance and licensed MIT OR Apache-2.0.

- **Version:** pinned exactly to `0.23.0-beta.3`, the `next` tag. This is the first version with the devnet
  parameter set: 36-byte public keys and messages, 5646-byte signatures. The stable `0.22.0` still has the EIP's
  32-byte keys and 7740-byte signatures.
- **Checked against the reference:** for seed `0x11…11`, `SphincsSecretKey.fromSeed` gives the same public key as
  `keygen(seed, STANDARD)` from ethereum/lean-sphincs' `evm/sphincs.py`. Signing `0x22…22 ‖ 0x00000000` gives the same
  bytes as the Python signature that the devnet accepted.
  - The Python reference is pinned at commit `2996a489792e249af4c2b0d4fff32a4d3b257fce`, file SHA-256
    `c487aa67513c268fbb5a5c410f6e5f789845dc62272c87cb99c839badfc4a310`.
- **Speed:** key generation takes about 40 ms and signing about 40 ms on one core, against about 2 minutes and
  17 seconds in Python. Signing therefore runs in CI unit tests too, and the e2e flow needs no key cache or helper
  process.
- **Platform:** a native addon (napi-rs), loaded from a per-platform optional package (for example
  `lean-pq-linux-x64-gnu`). CI runs on linux x64.
- **Key capacity:** a key signs at most 340,000 messages. Every run makes a fresh random key.

### Alternatives Considered

- **Follow the EIP text (leanVM crate or `lean-pq` 0.22.0):** rejected, because the devnet does not accept those
  proofs.
- **Python reference `sphincs.py`, run from TypeScript:** it gives the same output, but keygen is about 3000 times and signing about
  400 times slower. It would need a helper process, and could not run in CI. It is used only to produce the test
  vector that cross-checks `lean-pq`.
- **Build and measure `LeanSphincs.sol` (proof frame vs. EVM verifier):** dropped at the user's request. The protocol
  verifier is the subject of this project. `gas.json` already gives the EVM cost, and quoting it is enough for the
  comparison.

---

## Tech Specs

### Client (`client/src/`)

- **`proof.ts`**, extended:
  - `LEANSPHINCS_PUBLIC_KEY_LENGTH = 36`
  - `LEANSPHINCS_SIGNATURE_LENGTH = 5646`
  - `LEANSPHINCS_PROOF_GAS_LIMIT = 21_300n` (21200 for the verifier plus 100 for warm access; 21299 is rejected on the
    devnet)
  - `leanSphincsKey(pk)`, which returns `keccak256(pk)`
  - `leanSphincsMessage(msg)`, which returns `msg ‖ 0x00000000` (36 bytes)
  - `leanSphincsProofFrame(pk, sig, msg = zero)`, which builds a `PROOF` frame to `LEANSPHINCS_VERIFIER` with the
    data above. It checks the lengths.
- **`leanSphincs.ts`**, new: the signer, a thin wrapper around `lean-pq`.
  - `leanSphincsSigner(seed?)` resolves to `{ publicKey, key, sign(msg32) }`. It uses a random seed by default, and
    `key` is `keccak256(publicKey)`.
  - `sign` applies the message mapping, so callers pass the 32-byte frame `msg`.
  - `signLeanSphincsProof(signer, msg)` returns a complete proof frame.
- **Dependency:** `@kevaundray/lean-pq` `0.23.0-beta.3`, an exact version in `client/package.json` (`dependencies`).
- **Test vector**, `client/test/vectors/leansphincs.json`: seed, pk, msg, signature. It was produced by the Python
  reference, the signature was accepted on the devnet, and it is committed (about 12 KB).

### Tests

- **Unit tests (vitest, CI):**
  - frame encoding: layout, length 5746, key = `keccak256(pk)`, zero `msg` by default
  - length checks
  - message mapping
  - gas limit constant
  - a frame transaction with a leanSPHINCS proof frame round-trips through `encode`/`decode`
  - the signer reproduces the committed vector's public key and signature from its seed, and `sphincsVerify` accepts
    it
  - `sphincsVerify` rejects the signature over the other mapping (`0x00000000 ‖ msg`) and over a flipped byte
- **End to end (`client/scripts/e2e.ts`, devnet, manual):**
  - Positive:
    - deploy `FrameSignerFactory.deploy(LEANSPHINCS_VERIFIER, keccak256(pk))`
    - create a Safe with that owner
    - execute a transfer authorized only by a leanSPHINCS proof frame with `msg = safeTxHash`
  - Negative:
    - a flipped signature byte is rejected by the node
    - a correct proof for a different `safeTxHash` is included, but the SENDER frame reverts (`GS024`), as in the secp256k1 negative case
    - a gas limit of 21299 is rejected

### Benchmark (`client/scripts/benchmark.ts`, `docs/gas.md`)

**Variant D:** frame tx with frames PROOF (owner, leanSPHINCS), PROOF (relayer, secp256k1), VERIFY and SENDER. The
owner is a `FrameSigner` with a leanSPHINCS key.

**Report:**

- total gas
- the same columns as A to C
- the calldata floor
- transaction size

On the devnet, a test transaction cost 395900 gas at both proof frame gas limits (21300 and 30000). The EIP-7623
calldata floor (about 64 gas per byte of frame data) sets the total, so the proof frame gas is hidden. The doc
explains this and also shows the execution gas without the floor.

**Quoted from `evm/gas.json` (same commit):**

- `LeanSphincs.sol` costs 82952 execution gas for a 5646-byte signature and 5860 bytes of calldata.
- The repository's README gives a 390040 gas calldata floor.

Neither is measured here.

### Docs

- `docs/frame-transactions.md`: correct the `0x81a3` row and add a "leanSPHINCS on the devnet" section with the format,
  the mapping and the sources above.
- `docs/gas.md`: variant D and the comparison.
- `AGENTS.md`: the leanSPHINCS client entry points and the beta dependency.

---

## Implementation Phases

Commit messages: `[LeanSPHINCS <N>] …`. Branches: `epic/leansphincs/phase-<N>`, each based on the one before.

### Phase 1: Proof frames and signing

Depends on: plan merged.

- `client/src/proof.ts`: leanSPHINCS constants, `leanSphincsKey`, `leanSphincsMessage`, `leanSphincsProofFrame`.
- `client/src/leanSphincs.ts`, `client/src/index.ts`, `client/package.json` and lock file: the signer and the
  dependency.
- `client/test/vectors/leansphincs.json` (written by the orchestrator from the devnet-accepted vector) and
  `client/test/leanSphincs.test.ts`: the unit tests listed above.
- `docs/frame-transactions.md`: devnet format section and corrected table row. `AGENTS.md`: entry points.

### Phase 2: End-to-end flow

Depends on: phase 1.

- `client/scripts/e2e.ts`: a leanSPHINCS section after the secp256k1 flow, with the positive and negative cases listed
  in "Tests".
- `docs/devnet.md`: what the flow now covers.
- Verified manually on the devnet by the orchestrator, because CI has no devnet.

### Phase 3: Benchmark

Depends on: phase 2.

- `client/scripts/benchmark.ts`: variant D.
- `docs/gas.md`: results table with D, floor analysis, and the quoted `LeanSphincs.sol` numbers with their source.
- Rerun on the devnet; the A to C numbers are refreshed if they changed.

### Phase 4: Cleanup

Depends on: phase 3. Remove this epic file.

---

## Open Questions and Assumptions

- **The message mapping is undocumented.** `msg ‖ 0x00000000` was found by testing on the devnet: signatures over
  `0x00000000 ‖ msg` are always rejected, and signatures over `msg ‖ 0x00000000` are accepted. No document, comment
  or source file I found states it. Reading reth's verifier source (commit `5f26a52`) could confirm it and the 21200
  gas cost. Until then, the docs mark both as measured, not specified.
- **The EIP and the devnet differ.** The EIP text names other parameters (see the table above). If the devnet or the
  EIP changes, the constants in `proof.ts`, the `lean-pq` version and the test vector must change too. The docs name the reth commit the
  numbers were measured on.
- **Mempool verification budget:** a frame transaction with the leanSPHINCS proof frame was accepted with a 30000 gas
  budget and rejected with 50000 or more ("verification gas budget exceeded"). The exact limit is not needed, since the
  client uses 21300.
- **Beta dependency:** `lean-pq` 0.23.0 is a beta. Its parameter set may still change before the stable release. The
  exact pin and the test vector (from an independent implementation, accepted by the devnet) catch such a change.
  Move the pin to the stable 0.23.0 once it is published and still passes.
