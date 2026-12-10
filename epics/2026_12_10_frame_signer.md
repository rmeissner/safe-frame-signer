# Plan: Safe Frame Signer

Component: whole repository (new Foundry project in the root, `client/` TypeScript package, `devnet/` tooling).

PR strategy: merge each

---

## Overview

Add a Safe owner that does no signature verification in EVM code. A signature over the Safe transaction hash is checked by the protocol in an [EIP-8141](https://eips.ethereum.org/EIPS/eip-8141) proof frame. The owner contract only asks whether the transaction proves that claim, using the `HASCLAIM` (`0xb4`) instruction.

The repository is empty, so the epic also sets it up for agentic development and adds tools to run a local devnet with frame transaction support.

Steps (one PR each):

1. **Repository setup**: Foundry project, Safe and forge-std dependencies, CI, `README.md`, `AGENTS.md`, `CLAUDE.md`, PR template.
2. **Local devnet**: Kurtosis config and scripts for a private network running the Nethermind `hegota-devnet-0` image.
3. **`FrameSigner` contract**: a Yul ERC-1271 signer that answers `isValidSignature` with `HASCLAIM`.
4. **`FrameSignerFactory` and Safe integration tests**: deterministic deployment of signers, and Foundry tests of a Safe that uses one as an owner.
5. **Frame transaction client**: a TypeScript library that encodes, hashes, signs and sends type `0x06` transactions.
6. **End-to-end flow**: deploy the Safe and signer contracts to the devnet and execute a Safe transaction authorized only by a proof frame.
7. **Cleanup**: remove this epic file.

Phases 2, 3 and 5 can run in parallel once phase 1 is merged.

---

## Architecture Decision

### Signer model: Safe owner through ERC-1271

A `FrameSigner` is a contract owner of an unmodified Safe v1.5.0. It is bound to one claim key, `(verifier, key)`, for example `(SECP256K1_VERIFIER, signer address)` or `(LEANSPHINCS_VERIFIER, public key)`.

Safe's `checkNSignatures` handles a contract signature (`v == 0`) by calling `isValidSignature(bytes32 dataHash, bytes signature)` on the owner with `STATICCALL`. `FrameSigner` returns the ERC-1271 magic value `0x1626ba7e` if and only if:

```
HASCLAIM(verifier, key, dataHash) == 1
```

The real signature never reaches the EVM. It sits in a proof frame of the same frame transaction:

```
data = key (32 bytes) || msg = safeTxHash (32 bytes) || proof
```

Every claim must hold before any other frame runs, so a `1` means that the verifier accepted the proof for `key` and `safeTxHash`. The `signature` bytes passed to `isValidSignature` are ignored. They are expected to be empty.

A typical frame transaction:

| # | Mode   | Target               | Data                                          | Purpose |
|---|--------|----------------------|-----------------------------------------------|---------|
| 0 | PROOF  | `SECP256K1_VERIFIER` | `owner ‖ safeTxHash ‖ v‖r‖s`                  | Safe owner's signature over the Safe transaction hash |
| 1 | PROOF  | `SECP256K1_VERIFIER` | `relayer ‖ 0x00…00 ‖ v‖r‖s`                   | Relayer's signature over the canonical signature hash |
| 2 | VERIFY | `None` (relayer EOA) | empty, flags `0x3`                            | Default code approves execution and payment |
| 3 | SENDER | Safe                 | `execTransaction(…, signatures)`              | Runs the Safe transaction |

`signatures` holds one 65-byte contract-signature entry per `FrameSigner` (`r` = signer address, `s` = offset of the dynamic part, `v = 0`) and an empty dynamic part. Several `FrameSigner` owners with proof frames can meet a threshold, and they can be mixed with normal ECDSA owners.

The `FrameSigner` binds only to `(verifier, key)`. It does not limit which frame transaction carries the claim. Replay protection comes from the Safe nonce in `safeTxHash`, as it does for ECDSA owners today. EIP-8141's "unchecked fields" warning applies to `VERIFY` code that approves the sender. It does not apply here, because the Safe never approves a frame transaction. The relayer's own sender approval uses the canonical signature hash.

### Opcode emission: Yul object with `verbatim`

Solidity cannot emit `HASCLAIM`, and inline assembly in Solidity cannot use `verbatim`. `FrameSigner` is therefore a standalone Yul object (`src/FrameSigner.yul`), compiled by Foundry. The opcode is wrapped in one function, following the EIP's reference `CanonicalPaymasterPay.yul`:

```yul
// HASCLAIM takes verifier on top of the stack, then key, then msg.
function hasClaim(verifier, key, msg) -> found {
    found := verbatim_3i_1o(hex"b4", verifier, key, msg)
}
```

`verifier` and `key` are constructor arguments that are stored as immutables in the runtime code (`setimmutable` / `loadimmutable`), so each check costs no `SLOAD`. Solidity code (factory, tests, scripts) uses an `IFrameSigner` interface.

### Alternatives Considered

- **Safe as frame transaction sender** (the Safe calls `APPROVE` in its own `VERIFY` frame): `APPROVE` must run with `ADDRESS == tx.sender`. Safe's fallback handler runs through `CALL`, so this would need a modified Safe singleton or a module system for validation. That is a much larger change. It is out of scope and can be a later epic.
- **A raw-bytecode `HASCLAIM` helper called from Solidity**: easier to test in Solidity, but it costs an extra call per check and adds a second contract that must be trusted. Rejected in favor of the Yul object.
- **A newer solc that supports EIP-8141 opcodes**: no released solc supports them yet.
- **Verifying signatures in EVM (`ECRECOVER`)**: this is what Safe already does, and it is what the epic avoids.

---

## Tech Specs

### Repository layout (after the epic)

```
foundry.toml
src/FrameSigner.yul            # ERC-1271 signer, HASCLAIM via verbatim
src/FrameSignerFactory.sol     # CREATE2 deployment of FrameSigner
src/interfaces/IFrameSigner.sol
src/libraries/FrameConstants.sol   # verifier addresses, opcodes, magic values
test/                          # forge tests (+ test/yul/ harness)
script/                        # forge scripts (devnet deployment)
lib/                           # forge-std, safe-smart-account v1.5.0 (git submodules)
client/                        # TypeScript (Node 22, viem, vitest)
devnet/                        # Kurtosis network params + scripts
docs/                          # architecture, devnet, frame transactions
README.md  AGENTS.md  CLAUDE.md
.github/workflows/ci.yml  .github/pull_request_template.md
```

### `FrameSigner` (Yul)

- Constructor input: `abi.encode(address verifier, bytes32 key)`, appended to the creation code.
- `isValidSignature(bytes32,bytes)` (`0x1626ba7e`): returns `0x1626ba7e` (ABI-encoded `bytes4`) if `hasClaim(verifier, key, hash)` is `1`, otherwise `0xffffffff`.
- `verifier()` and `key()` getters.
- Any other selector, and any call with value, reverts.
- Outside a frame transaction `HASCLAIM` is not available. Within a non-frame transaction the call halts, so the Safe sees an invalid signature.

### `FrameSignerFactory` (Solidity)

- `deploy(address verifier, bytes32 key) returns (address)`: deploys with `CREATE2` and salt `0`. Constructor arguments are part of the init code, so the address depends only on `(verifier, key)`. It is idempotent: if the signer already exists, it returns its address.
- `predict(address verifier, bytes32 key) returns (address)`.
- The Yul creation code is embedded as a constant generated at build time (`forge inspect` output in a checked-in file, checked in CI), so the factory does not depend on `vm.getCode`.

### Testing `HASCLAIM` in Foundry

revm in Foundry does not know `0xb4`: executing it halts. The tests therefore:

- Compile a test harness `test/yul/FrameSignerHarness.yul` that is the same object, except that `hasClaim` reads a claim set from a mock contract with `staticcall`. A CI check (`script/check-harness.sh`) diffs the two files and fails if they differ anywhere outside the marked `hasClaim` block.
- Assert that the production bytecode contains the `b4` instruction at the expected place, and that calling it in revm halts (Safe rejects the signature).
- Run the positive path against a real `HASCLAIM` only on the devnet (phase 6).

### Devnet

- Kurtosis [`ethereum-package`](https://github.com/ethpandaops/ethereum-package), as in the [Nethermind private networks guide](https://docs.nethermind.io/2.2.0/fundamentals/private-networks/).
- `devnet/network_params.yaml`: one participant, EL `nethermind` with image `ethpandaops/nethermind:hegota-devnet-0`, CL `lighthouse` with image `ethpandaops/lighthouse:hegota-devnet-0`, `gloas_fork_epoch: 0`, `heze_fork_epoch: 1` (from the [hegota-devnet-0 spec](https://notes.ethereum.org/@ethpandaops/hegota-devnet-0)), and a short slot time. No additional services, except `dora` as an optional block explorer.
- `devnet/start.sh` runs `kurtosis run --enclave safe-frame-devnet github.com/ethpandaops/ethereum-package@<pinned version> --args-file devnet/network_params.yaml`, waits for the Bogota/Heze fork, and writes `devnet/.env` (RPC URL, chain ID, a prefunded key from the package's default mnemonic).
- `devnet/stop.sh` removes the enclave. `devnet/status.sh` prints the endpoints.
- Image tags, package version and fork epochs are variables at the top of the scripts, so a new devnet tag is a one-line change.

### Client (`client/`)

- `frameTx.ts`: types for frames and frame transactions, constants (`FRAME_TX_TYPE = 0x06`, modes, flags, verifier addresses).
- `encode.ts`: RLP encoding of `[chain_id, nonce_keys, nonce, sender, frames, fees, blob_versioned_hashes]`, with `frames = [[mode, flags, target, [execution, state], value, data], …]`.
- `hash.ts`: `computeSigHash` (proof frame `data` elided to `[claim, len(proof)]`), and the transaction hash `keccak(0x06 ‖ rlp([sig_hash, witness_hash]))`.
- `proof.ts`: builds secp256k1 proof frames (`v ‖ r ‖ s`, `v ∈ {0,1}`, low-s, raw digest without prefix) for an explicit `msg` or the canonical signature hash.
- `send.ts`: `eth_sendRawTransaction`, and receipt polling.
- `safe.ts`: Safe transaction hash (EIP-712), and the contract-signature encoding for `FrameSigner` owners.
- Tests with vitest: encoding round trips, hashes against the EIP's examples or Nethermind test vectors where available, and the proof layout.

### CI (`.github/workflows/ci.yml`)

- `forge fmt --check`, `forge build --sizes`, `forge test`.
- From phase 3: the harness diff check.
- From phase 5: `npm ci`, lint, typecheck and `vitest` in `client/`.
- The devnet end-to-end run stays local (Docker and Kurtosis are too heavy for CI). It is documented in `docs/devnet.md`.

---

## Implementation Phases

### Phase 1 — Repository setup

**Depends on:** none. **Parallel:** no (everything builds on it).

- `forge init`-style layout: `foundry.toml` (solc version, optimizer, `evm_version`, fmt settings), `.gitignore`, `remappings.txt`.
- Git submodules: `lib/forge-std`, `lib/safe-smart-account` pinned to `v1.5.0`.
- `README.md`: what the project is, the architecture in short, quick start (build, test, devnet), and links to the EIP and Safe.
- `AGENTS.md`: project overview, layout, commands (build, test, fmt, devnet), conventions (Yul for new opcodes, one purpose per PR, epics under `epics/`, PR template), the testing strategy for unsupported opcodes, and links to docs.
- `CLAUDE.md`: a short file that imports `AGENTS.md` (`@AGENTS.md`) and adds Claude-specific notes only.
- `.github/pull_request_template.md`, `.github/workflows/ci.yml` (forge jobs).
- `docs/frame-transactions.md`: short notes on the parts of EIP-8141 this project uses (proof frames, `HASCLAIM`, verifier addresses).
- A placeholder test so that CI is green.

### Phase 2 — Local devnet

**Depends on:** 1. **Parallel:** with 3 and 5.

- `devnet/network_params.yaml`, `devnet/start.sh`, `devnet/stop.sh`, `devnet/status.sh`, `devnet/README.md` (or `docs/devnet.md`).
- Prerequisite checks (Docker, Kurtosis CLI) with clear errors.
- Smoke check in `start.sh`: `eth_chainId` and a block number past the fork.
- Update `README.md` / `AGENTS.md` with the devnet commands.

### Phase 3 — `FrameSigner` contract

**Depends on:** 1. **Parallel:** with 2 and 5.

- `src/FrameSigner.yul`, `src/interfaces/IFrameSigner.sol`, `src/libraries/FrameConstants.sol`.
- `test/yul/FrameSignerHarness.yul`, a `MockClaims` contract, `script/check-harness.sh`, CI step.
- `test/FrameSigner.t.sol`: magic value with the claim, `0xffffffff` without it, the right verifier and key are passed, other selectors and value revert, getters, and production bytecode halting in revm.

### Phase 4 — `FrameSignerFactory` and Safe integration tests

**Depends on:** 3. **Parallel:** with 2 and 5.

- `src/FrameSignerFactory.sol`, embedded creation code and its CI freshness check.
- `test/FrameSignerFactory.t.sol`: predicted address, idempotent deploy, different keys give different addresses.
- `test/SafeIntegration.t.sol`: a Safe v1.5.0 proxy with harness-based signer owners. `execTransaction` succeeds with a claim, fails (`GS024`/`GS026`) without one, a threshold of 2 with two `FrameSigner`s works, mixing with an ECDSA owner works, and a replayed transaction fails on the nonce.

### Phase 5 — Frame transaction client

**Depends on:** 1. **Parallel:** with 2, 3 and 4.

- `client/package.json`, `tsconfig.json`, linting, vitest. `src/frameTx.ts`, `encode.ts`, `hash.ts`, `proof.ts`, `send.ts`, `safe.ts` and their tests.
- Add the client job to CI.
- If this goes over the size budget, split it: 5a (encoding and hashing) and 5b (proofs, sending, Safe helpers).

### Phase 6 — End-to-end flow on the devnet

**Depends on:** 2, 4, 5.

- `script/DeployDevnet.s.sol`: deploys the Safe singleton, proxy factory, compatibility fallback handler and `FrameSignerFactory` (or uses the Safe singleton factory if the devnet has it).
- `client/scripts/e2e.ts`: creates a `FrameSigner` for a fresh secp256k1 key, creates a Safe with it as the only owner, funds it, and sends a frame transaction (proof frames, relayer `VERIFY`, `SENDER` frame calling `execTransaction`) that transfers ETH out of the Safe. It checks the receipt and the balances, and checks that the same transaction without the owner's proof frame is rejected.
- `docs/devnet.md`: the full walk-through.

### Phase 7 — Remove the epic file

**Depends on:** 1–6.

- Delete `epics/2026_12_10_frame_signer.md`, and update any links to it.

---

## Open Questions and Assumptions

- **Assumption:** The `ethpandaops/nethermind:hegota-devnet-0` image implements the EIP-8141 revision that this plan uses: `HASCLAIM = 0xb4`, `SECP256K1_VERIFIER = 0x81a1`, and proof frames as mode `3`. The verifier addresses are provisional in the EIP. They are kept in one constants file (Solidity) and one constants module (TypeScript).
- **Assumption:** The `ethereum-package` supports the `heze_fork_epoch` parameter and the `hegota-devnet-0` images on its main branch. We pin a commit that works. If the Lighthouse `hegota-devnet-0` image is not usable, the fallback CL is Teku or Lodestar from the same devnet.
- **Assumption:** `HASCLAIM` works in `SENDER` frames and inside nested `STATICCALL`s. The EIP restricts it only in the pure context of proof frames.
- **Assumption:** Owners sign the raw `safeTxHash` (no EIP-191 prefix), because `SECP256K1_VERIFIER` recovers over `msg` directly. Wallet support for raw-digest signing is out of scope. The client signs with a local key.
- **Open:** Is the devnet's default code for EOAs (secp256k1 self-verification) enabled on `hegota-devnet-0`? If not, phase 6 uses a minimal Yul relayer account instead. This will be checked at the start of phase 6.
- **Open:** Should the factory be deployed with the Safe singleton factory (deterministic across chains) once a public network supports frames? This is out of scope here.
- **Out of scope:** Safe as frame transaction sender (`APPROVE` in a Safe `VERIFY` frame), a Safe{Wallet} UI integration, and audits.
