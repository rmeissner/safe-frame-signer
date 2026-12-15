# Plan: Frame account

Component: `src/` (new Yul object and factory), `test/`, `script/`, `client/`, `docs/`.

PR strategy: stacked

---

## Overview

A reference for the simplest possible EIP-8141 smart account: `FrameAccount`. It is bound to one immutable claim key
`(verifier, key)` and is meant as a drop-in replacement for an EOA. An EOA's built-in default code only accepts
`SECP256K1_VERIFIER`; `FrameAccount` does the same job for **any** verifier, for example secp256k1 or
leanSPHINCS (`P256_VERIFIER` is not on the hegota-devnet-0 devnet).

The account does one thing: in a `VERIFY` frame it approves the transaction if the whole frame transaction is signed
by its key, that is if `HASCLAIM(verifier, key, TXPARAM(SIG_HASH))` is 1. Any other call succeeds and does nothing,
like an EOA. Calls are made by the account through `SENDER` frames, which need no account code: the protocol calls
the frame's target with `CALLER = tx.sender`.

This is not specific to Safe. It lives in this repository because the tooling (Yul with `verbatim`, harness tests,
factory, client, devnet) is already here.

Steps (one PR each, stacked):

1. **Harness tooling**: `script/check-harness.sh` and `script/gen-creation-code.sh` handle more than one Yul object.
   No behaviour change for `FrameSigner`.
2. **Account contract**: `src/FrameAccount.yul`, its interface, the test harness and Foundry tests.
3. **Factory**: `FrameAccountFactory` (`CREATE2`), generated creation code, devnet deployment.
4. **Client**: helpers to predict and deploy an account and to build its frames, with unit tests.
5. **End to end**: a devnet run with secp256k1 and leanSPHINCS accounts deployed by a relayer transaction, plus
   rejection cases and an informational try of deployment inside the first frame transaction.
6. **Benchmark**: the account against an EOA's default code and a regular transaction, in `docs/gas.md`.
7. **Cleanup**: remove this epic file.

---

## Architecture Decision

### Behaviour of `FrameAccount`

The runtime code mirrors EIP-8141's default code for the `VERIFY` case, with the verifier and key taken from
immutables instead of `SECP256K1_VERIFIER` and the account's address:

```text
if calldata is exactly verifier() or key():          return the immutable           (any caller)
if CALLER == ENTRY_POINT (0xaa):
    if FRAMEPARAM(MODE, current frame) == VERIFY:
        require calldatasize == 0                    (as the default code)
        scope := FRAMEPARAM(ALLOWED_SCOPE, current frame)
        require scope != 0
        require HASCLAIM(verifier, key, TXPARAM(0x08))   (canonical signature hash)
        APPROVE(0, 0, scope)
stop                                                 (EOA-like: success, no return data)
```

- **Order of checks.** `TXPARAM`, `FRAMEPARAM` and `HASCLAIM` halt outside a frame transaction. Only frame
  transactions call with `CALLER == ENTRY_POINT`, so the caller check comes first and a regular ETH transfer never
  reaches a frame opcode. This keeps the account usable from regular transactions (it receives ETH like an EOA).
- **Signature hash, not a frame-specific message.** The claim is over the canonical signature hash, which commits to
  every frame (with proofs elided). This is what "the whole bundle is signed" means, and it is what EIP-8141
  recommends for custom validation that grants `APPROVE_EXECUTION`. Replay protection is the sender nonce in the
  hash, which `APPROVE` with a payment scope increments.
- **Scope.** The account approves exactly the frame's allowed scope (`flags & 0x3`), as the default code does. With
  `0x3` it is sender and payer; with `0x2` it is only the sender and someone else pays; with `0x1` it pays for
  another sender's transaction (the protocol requires that sender to be approved first, and the key still signed
  the whole transaction).
- **No other behaviour.** `DEFAULT` and `SENDER` frames that target the account, and every other call, stop with
  success. There is no `execute` function, no ERC-1271 and no set-delegate. `verifier()` and `key()` are read-only
  getters, as in `FrameSigner`.
- **Constructor.** As `FrameSigner`: `abi.encode(verifier, key)` appended to the creation code; a dirty verifier, a
  zero key or call value revert.
- **Opcodes.** Four EIP-8141 instructions, each wrapped in its own `verbatim` function: `HASCLAIM` (`0xb4`),
  `TXPARAM` (`0xb0`), `FRAMEPARAM` (`0xb3`) and `APPROVE` (`0xaa`). All are provisional and follow the EIP draft.

### Testing approach

As for `FrameSigner` (AGENTS.md, "Testing strategy for unsupported opcodes"): a harness object
`test/yul/FrameAccountHarness.yul` is identical to `src/FrameAccount.yul` except for one marked block that holds the
four opcode functions. In the harness they read from a mock contract (`test/mocks/MockFrame.sol`) that the tests
configure: claims, sig hash, current frame mode and allowed scope. `APPROVE` halts the frame like `RETURN`; the
harness version returns a recognisable payload (`APPROVE` marker and scope) so the tests can tell an approval from a
plain stop. `script/check-harness.sh` is extended to check this pair with its own marker.

The production bytecode is checked for the four opcodes and for halting in revm. The positive path is tested on the
devnet only.

### Deployment

A `FrameAccountFactory` deploys accounts with `CREATE2` (salt 0), so the address depends only on `(verifier, key)`
and can be funded before deployment, like an EOA address derived from a key. The factory keeps no storage, which
EIP-8141 requires of a factory used in a deploy frame. EIP-8141 Example 1b deploys the account in a `DEFAULT` frame
before the `VERIFY` frame of the same transaction. That puts the deploy in the validation prefix, which the public
mempool limits (`MAX_VERIFY_GAS` = 100000), so the main path is different: a third account (the relayer) funds the
predicted address and deploys the account with a regular transaction to `FrameAccountFactory.deploy`. A front-run
deployment is harmless (same code, same address, `deploy` is idempotent). The e2e run tries the self-paying deploy
frame once, as an informational case.

The factory duplicates the 37 lines of `FrameSignerFactory` instead of sharing a base contract, to keep the existing
contract unchanged and each file readable on its own.

### Alternatives Considered

- **Verify in a `SENDER`-frame `execute` function** (classic smart account with calls routed through the account):
  rejected. `SENDER` frames already call any target as the account, so routing adds code and gas for nothing.
- **Accept a frame-specific `msg` instead of the signature hash:** rejected. It would not bind the other frames, and
  EIP-8141 advises against it for approvals.
- **Strict account that reverts on unknown calls:** rejected at the user's request in favour of EOA-like behaviour,
  so the account can receive ETH from contracts and regular transactions.
- **ERC-1271 on the account:** left out to keep the reference minimal. `FrameSigner` already shows that pattern.
- **EIP-7851 migration of an ECDSA EOA** (default-code set-delegate to a `FrameAccount` with an ECDSA-disabled
  delegation): rejected, because the migration transaction exposes the ECDSA public key in the mempool, and a quantum
  attacker could recover the key and front-run the migration; not PQ secure.
- **Solidity with inline assembly:** not possible, solc cannot emit the opcodes (AGENTS.md conventions).

---

## Tech Specs

### Contracts (`src/`)

- `src/FrameAccount.yul`: object `FrameAccount`, behaviour as above.
- `src/interfaces/IFrameAccount.sol`: `verifier()`, `key()`, NatSpec that describes the `VERIFY` behaviour.
- `src/libraries/FrameConstants.sol`: add `ENTRY_POINT` (`0xaa`), the opcode bytes of `TXPARAM`, `FRAMEPARAM`,
  `APPROVE`, and the parameter indices used (`TXPARAM_SIG_HASH = 0x08`, `TXPARAM_FRAME_INDEX = 0x0a`,
  `FRAMEPARAM_MODE = 0x02`, `FRAMEPARAM_ALLOWED_SCOPE = 0x06`, `FRAME_MODE_VERIFY = 1`).
- `src/FrameAccountFactory.sol`: `deploy(verifier, key)` and `predict(verifier, key)`, event
  `FrameAccountDeployed`.
- `src/generated/FrameAccountCode.sol`: generated by `script/gen-creation-code.sh`.

### Scripts

- `script/check-harness.sh`: a list of `(production, harness, marker)` triples; `FrameSigner` keeps the `hasClaim`
  marker, `FrameAccount` uses `frame opcodes`.
- `script/gen-creation-code.sh`: a list of `(yul file, object, library name)`; writes one file per object.
- `script/DeployDevnet.s.sol`: also deploys `FrameAccountFactory`, key `frameAccountFactory` in
  `deployments/devnet.json`.

### Foundry tests

- `test/FrameAccount.t.sol` (harness):
  - constructor: stores verifier and key; reverts on a dirty verifier, a zero key, call value, short or long args
  - getters return the immutables, from any caller
  - `VERIFY` from `ENTRY_POINT` with the claim over the sig hash: approves with the frame's allowed scope, for each
    of `0x1`, `0x2`, `0x3`
  - `VERIFY` reverts: no claim, a claim over another hash, another key, another verifier, scope 0, non-empty
    calldata
  - `DEFAULT` frame from `ENTRY_POINT`, `SENDER` self-call, any other caller with any calldata, plain ETH transfer:
    succeed, no approval, no return data, no opcode touched for non-`ENTRY_POINT` callers (the mock reverts if it is
    read)
- `test/FrameAccount.t.sol` (production bytecode): contains the four opcodes; a call from `ENTRY_POINT` halts in
  revm; a call from any other address does not.
- `test/FrameAccountFactory.t.sol`: deterministic address, idempotent deploy, deployed code equals the compiled
  runtime with immutables, event, rejected inputs.

### Client (`client/src/`)

- `frameAccount.ts` (new):
  - `predictFrameAccount(factory, verifier, key)` (pure computation, same as the factory's `predict`)
  - `deployFrameAccountData(verifier, key)`: calldata of `FrameAccountFactory.deploy`
  - `frameAccountVerifyFrame(scope = APPROVE_EXECUTION_AND_PAYMENT)`: `VERIFY` frame, target `null` (the sender),
    empty data, gas limit `FRAME_ACCOUNT_VERIFY_GAS_LIMIT` (measured on the devnet in phase 5, an estimate before)
  - `deployFrameAccountFrame(factory, verifier, key)`: `DEFAULT` frame that deploys the account
- Unit tests (vitest): address prediction against a vector from the Foundry test, frame layouts, encode/decode
  round trip of a transaction with the account as sender.

### End to end (`client/scripts/frameAccount.ts`, `npm run e2e:account`, devnet, manual)

For a secp256k1 key and a leanSPHINCS key:

- **deploy by the relayer:** predict the address, fund it from the relayer, deploy with a regular relayer transaction
  to `FrameAccountFactory.deploy`, check code and getters.
- **first transaction:** frame transaction with sender = account (nonce 1): `PROOF` (key over the sig hash),
  `VERIFY` (flags `0x3`), `SENDER` (ETH transfer to a fresh address).
- **second transaction:** the same, with the nonce incremented.
- **rejected by the node** (assert the error text): no proof frame; a proof by another key; a proof over a
  non-canonical `msg`; `VERIFY` with flags 0.
- Check the receipts, the frame statuses, the balances and the account nonce.
- **informational:** the self-paying deploy (a `DEFAULT` deploy frame before `VERIFY`) with a fresh key; the result
  is recorded, a rejection does not fail the run.

The secp256k1 case also shows the account next to the EOA it replaces: the same key as an EOA sends the same
transfer with default code (`PROOF`, `VERIFY` to `null`, `SENDER`).

### Benchmark (`client/scripts/benchmark.ts` or a sibling script, `docs/gas.md`)

The same ETH transfer from a warmed-up sender:

| Variant | Sender | Frames |
|---------|--------|--------|
| E | EOA, default code | PROOF (secp256k1), VERIFY, SENDER |
| F | `FrameAccount`, secp256k1 | PROOF, VERIFY, SENDER |
| G | `FrameAccount`, leanSPHINCS | PROOF, VERIFY, SENDER |
| H | EOA, regular EIP-1559 transaction | none |

Plus the deployment cost of a `FrameAccount` (factory transaction and deploy frame).

---

## Implementation Phases

Phases are stacked: each depends on the one before and none run in parallel. Each phase updates `AGENTS.md`
(layout, commands) for what it adds.

### Phase 1: Harness tooling for several Yul objects

- **Depends on:** none.
- `script/check-harness.sh` and `script/gen-creation-code.sh` take a list of objects (see Tech Specs). Only
  `FrameSigner` is listed; the output and `src/generated/FrameSignerCode.sol` stay byte for byte the same.
- About 60 changed lines. Refactor only.

### Phase 2: `FrameAccount` contract and tests

- **Depends on:** phase 1.
- `src/FrameAccount.yul`, `src/interfaces/IFrameAccount.sol`, constants in `FrameConstants.sol`,
  `test/yul/FrameAccountHarness.yul`, `test/mocks/MockFrame.sol`, `test/FrameAccount.t.sol`, `foundry.toml`
  (compilation restriction for the second harness), the new triple in `check-harness.sh`.
- `docs/frame-transactions.md`: a section on `APPROVE`, `TXPARAM`, `FRAMEPARAM` and the `VERIFY` frame as far as the
  account uses them.
- About 350 changed lines, of which about 100 are the harness copy, which `check-harness.sh` checks mechanically.

### Phase 3: `FrameAccountFactory` and deployment

- **Depends on:** phase 2.
- `src/FrameAccountFactory.sol`, `src/generated/FrameAccountCode.sol` (generated), the new entry in
  `gen-creation-code.sh`, `test/FrameAccountFactory.t.sol`, `script/DeployDevnet.s.sol`.
- About 180 changed lines, excluding generated code.

### Phase 4: Client helpers

- **Depends on:** phase 3 (factory ABI and address derivation).
- `client/src/frameAccount.ts`, `client/src/index.ts`, `client/test/frameAccount.test.ts`.
- About 200 changed lines.

### Phase 5: End to end on the devnet

- **Depends on:** phase 4.
- `client/scripts/frameAccount.ts`, `client/package.json` (`e2e:account`), `docs/devnet.md` (walk-through and
  expected output), `FRAME_ACCOUNT_VERIFY_GAS_LIMIT` set to the measured value (361).
- Needs a running devnet (Docker and Kurtosis, `docs/devnet.md`). If the devnet cannot be run, the phase agent
  stops and reports instead of committing an unverified script.
- About 280 changed lines.

### Phase 6: Gas benchmark

- **Depends on:** phase 5.
- Variants E to H and the deployment cost in the benchmark script and `docs/gas.md`.
- About 250 changed lines.

### Phase 7: Remove the epic file

- **Depends on:** phase 6.
- Delete `epics/2026_12_15_frame_account.md` after checking that every phase is implemented.

---

## Open Questions and Assumptions

- **Contracts as senders:** EIP-8141 states that EIP-3607 does not apply to frame transactions, so a contract can be
  `tx.sender`. Assumed to hold on the devnet (reth `hegota-devnet-0`); phase 5 verified it (frame transactions with the account as sender are accepted and executed).
- **Deploy frame before `VERIFY`:** the EIP allows it (Example 1b), but the deploy is part of the validation prefix,
  which exceeds `MAX_VERIFY_GAS` for the public mempool. Phase 5 measured on hegota-devnet-0: rejected with
  `verification gas budget exceeded`. Not a blocker, the main path deploys with a regular transaction. Follow-up:
  deploy in the first frame transaction (self-paying) if the mempool rules allow it later.
- **Mempool rules for custom `VERIFY` code:** the EIP only recommends ERC-7562-like restrictions. The account reads
  no storage and calls nothing, so it should pass any such rule. The gas limit of the `VERIFY` frame was measured in
  phase 5: 361 gas, the minimum the node accepts.
- **Opcode numbers, parameter indices and verifier addresses** follow the current EIP draft and are provisional, as
  for `FrameSigner`.
- **Nonce:** a contract account starts at nonce 1 (EIP-161), so the account's first frame transaction uses nonce 1.
  With a deploy frame the account has no nonce yet when the transaction is built (the informational case uses 0).
- **Not a Safe feature:** nothing in Safe or `FrameSigner` changes.
