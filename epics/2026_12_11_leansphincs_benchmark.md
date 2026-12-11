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

1. **Proof frame encoding**: `leanSphincsProofFrame` and constants in the client. Unit tests use a fixed test vector.
2. **Signer bridge**: run the pinned Python reference signer `sphincs.py` from TypeScript to create keys and signatures.
3. **End-to-end flow**: a Safe owned by a leanSPHINCS `FrameSigner` executes a transfer on the devnet, with negative
   cases.
4. **Benchmark**: variant D (leanSPHINCS `FrameSigner`) in `client/scripts/benchmark.ts` and `docs/gas.md`, with the
   `LeanSphincs.sol` numbers quoted.
5. **Cleanup**: remove this epic file.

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
- Signatures from the leanVM crate (7740 bytes) are rejected by the devnet at any gas limit.

### Signer: the Python reference implementation

Keys and signatures come from `evm/sphincs.py` of ethereum/lean-sphincs. It is a single file with no dependencies, and
the same repository's `LeanSphincs.sol` and `gas.json` are tested against it.

- **Pin:** commit `2996a489792e249af4c2b0d4fff32a4d3b257fce`, file SHA-256
  `c487aa67513c268fbb5a5c410f6e5f789845dc62272c87cb99c839badfc4a310`.
- **Fetch:** the client downloads the file on first use into `client/.cache/` (git-ignored) and refuses a file whose
  hash does not match. Nothing from that repository is committed, so no license files are needed. The repository is
  MIT OR Apache-2.0.
- **Speed:**
  - `keygen(seed, STANDARD)` takes about 2 minutes. `STANDARD` keeps 2^10 leaves of the top tree, enough for 1024
    signatures.
  - `sign` takes about 17 seconds.
  - Because of this, the signer is not run in CI. CI runs the unit tests against a committed test vector only.
- **Long-lived process:** the end-to-end flow needs the public key before it can compute what to sign. The Safe
  address depends on the signer address, which depends on `keccak256(pk)`. A single Python process therefore keeps the
  secret key in memory. It answers `keygen` and then `sign` requests as JSON lines on stdin/stdout, so key generation
  runs only once.

### Alternatives Considered

- **Follow the EIP text (leanVM Rust crate):** rejected, because the devnet does not accept those proofs.
- **Sign with [`@kevaundray/lean-pq`](https://www.npmjs.com/package/@kevaundray/lean-pq) (Node bindings of leanVM):**
  - It is fast and needs no Python, but it implements the leanVM parameter set, not the devnet's.
  - Version 0.22.0 has 32-byte public keys and 7740-byte signatures, and keys sign up to 2^30 messages. The devnet
    expects a 36-byte public key and a 5646-byte signature.
  - Rejected for now. If the devnet moves to the EIP parameters, it replaces the Python signer: same interface
    (`fromSeed`, `publicKey`, `sign`).
- **Rust signer for the devnet parameters:** none exists. Writing one is out of scope.
- **Build and measure `LeanSphincs.sol` (proof frame vs. EVM verifier):** dropped at the user's request. The protocol
  verifier is the subject of this project. `gas.json` already gives the EVM cost, and quoting it is enough for the
  comparison.
- **Vendor `sphincs.py` in the repository:** a pinned download with a hash check is just as reproducible, and keeps
  third-party code and license files out of the repository.
- **Generate a fresh key per run without a long-lived process:** this would need key generation twice, about
  4 minutes.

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
- **`leanSphincs.ts`**, new: the signer bridge.
  - `ensureSphincsPy()`: downloads the pinned file and checks its hash.
  - `startLeanSphincsSigner(seed)` returns `{ publicKey, sign(msg32), close() }`.
  - It spawns `python3 -I client/scripts/sphincs-signer.py <path to sphincs.py>`. The signer applies the 36-byte
    message mapping, so callers pass the 32-byte frame `msg`.
- **`client/scripts/sphincs-signer.py`**, new: loads `sphincs.py` by path and serves JSON lines.
  - Requests: `{"op":"keygen","seed":"0x…"}` and `{"op":"sign","msg":"0x…"}` (36 bytes).
  - Answers: `{"pk":"0x…"}` and `{"sig":"0x…"}`.
  - It also verifies every signature with `sphincs.verify` before answering.
- **Test vector**, `client/test/vectors/leansphincs.json`: seed, pk, msg, sig, generated once with the signer and
  committed (about 12 KB).

### Tests

- **Unit tests (vitest, CI):**
  - frame encoding: layout, length 5746, key = `keccak256(pk)`, zero `msg` by default
  - length checks
  - message mapping
  - gas limit constant
  - a frame transaction with a leanSPHINCS proof frame round-trips through `encode`/`decode`
- **Bridge tests (vitest, skipped unless `LEANSPHINCS_SLOW=1`):**
  - the bridge reproduces the committed vector from its seed
  - it rejects a tampered `sphincs.py`, checked with a temporary file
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
- `AGENTS.md`: the commands for the signer (Python 3 needed, slow, not in CI).

---

## Implementation Phases

Commit messages: `[LeanSPHINCS <N>] …`. Branches: `epic/leansphincs/phase-<N>`, each based on the one before.

### Phase 1: Proof frame encoding

Depends on: plan merged.

- `client/src/proof.ts`: leanSPHINCS constants, `leanSphincsKey`, `leanSphincsMessage`, `leanSphincsProofFrame`.
- `client/test/vectors/leansphincs.json`: the test vector (generated with the phase 2 script, run locally once by
  the orchestrator, already measured valid on the devnet).
- `client/test/leanSphincs.test.ts`: unit tests listed above.
- `docs/frame-transactions.md`: devnet format section and corrected table row.

### Phase 2: Signer bridge

Depends on: plan merged (independent of phase 1, stacked on it to keep one chain).

- `client/scripts/sphincs-signer.py`, `client/src/leanSphincs.ts`, `.gitignore` (`client/.cache/`).
- `client/test/leanSphincsSigner.test.ts`: slow tests behind `LEANSPHINCS_SLOW=1`. Fast tests for the hash check and
  the JSON-lines protocol, using a stub script.
- `AGENTS.md`: commands and requirements.

### Phase 3: End-to-end flow

Depends on: phases 1 and 2.

- `client/scripts/e2e.ts`: a leanSPHINCS section, run with `npm run e2e -- --leansphincs`. Without the flag, the
  existing secp256k1 flow runs unchanged and fast.
- Positive and negative cases as listed in "Tests".
- `docs/devnet.md`: how to run it, and the expected time (about 3 minutes).
- Verified manually on the devnet by the orchestrator, because CI has no devnet.

### Phase 4: Benchmark

Depends on: phase 3.

- `client/scripts/benchmark.ts`: variant D, behind the same flag, sharing a signer process across runs.
- `docs/gas.md`: results table with D, floor analysis, and the quoted `LeanSphincs.sol` numbers with their source.
- Rerun on the devnet; the A to C numbers are refreshed if they changed.

### Phase 5: Cleanup

Depends on: phase 4. Remove this epic file.

---

## Open Questions and Assumptions

- **The message mapping is undocumented.** `msg ‖ 0x00000000` was found by testing on the devnet: signatures over
  `0x00000000 ‖ msg` are always rejected, and signatures over `msg ‖ 0x00000000` are accepted. No document, comment
  or source file I found states it. Reading reth's verifier source (commit `5f26a52`) could confirm it and the 21200
  gas cost. Until then, the docs mark both as measured, not specified.
- **The EIP and the devnet differ.** The EIP text names other parameters (see the table above). If the devnet or the
  EIP changes, the constants in `proof.ts` and the test vector must change too. The docs name the reth commit the
  numbers were measured on.
- **Mempool verification budget:** a frame transaction with the leanSPHINCS proof frame was accepted with a 30000 gas
  budget and rejected with 50000 or more ("verification gas budget exceeded"). The exact limit is not needed, since the
  client uses 21300.
- **Assumption:** `STANDARD` keys (1024 signatures) are enough for tests and benchmarks. Every run generates a new
  key, so no key is reused across runs.
- **Assumption:** Python 3 is available wherever the e2e flow or the benchmark runs (it is not needed for CI).
- **Assumption:** `raw.githubusercontent.com` is reachable for the one-time download of `sphincs.py`.
