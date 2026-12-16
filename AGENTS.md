# AGENTS.md

## Overview

Safe Frame Signer is a Safe owner that does no signature verification in EVM code. A signature over the Safe
transaction hash is verified by the protocol in an [EIP-8141](https://eips.ethereum.org/EIPS/eip-8141) proof frame.
The owner contract (`FrameSigner`, an ERC-1271 signer) only asks whether the transaction proves the claim
`(verifier, key, safeTxHash)` with the `HASCLAIM` (`0xb4`) instruction. It works with an unmodified Safe v1.5.0.

## Design

- `FrameSigner` is a contract owner of an unmodified Safe. Safe calls `isValidSignature` on it with `STATICCALL`; it
  returns the magic value only if `HASCLAIM(verifier, key, hash)` is 1. The `signature` argument must be empty (any
  other calldata is rejected), because the real signature sits in a proof frame of the same frame transaction:
  `data = key || safeTxHash || proof`. The legacy `isValidSignature(bytes,bytes)` of Safe 1.3.0 and 1.4.1 is also
  supported (the claim is over `keccak256(data)`).
- The claim binds only `(verifier, key)`, not the frame transaction that carries it. Replay protection is the Safe
  nonce inside `safeTxHash`, as for ECDSA owners. Owners sign the raw `safeTxHash` (no EIP-191 prefix), because
  `SECP256K1_VERIFIER` recovers over `msg` directly.
- `verifier` and `key` are immutables of the runtime code, set by the constructor (`abi.encode(verifier, key)`
  appended to the creation code; a dirty verifier or a zero key reverts).
- Out of scope: the Safe as frame transaction sender (`APPROVE` in a Safe `VERIFY` frame, which needs a modified
  Safe), a Safe{Wallet} UI integration and audits.

## Layout

Implemented:

- `foundry.toml`, `remappings.txt`: Foundry configuration (solc 0.8.30, evm `prague`).
- `lib/`: git submodules `forge-std` and `safe-smart-account` (pinned to `v1.5.0`).
- `src/FrameSigner.yul`, `src/interfaces/IFrameSigner.sol`, `src/libraries/FrameConstants.sol`: the signer.
- `src/FrameAccount.yul`, `src/interfaces/IFrameAccount.sol`: minimal EIP-8141 smart account bound to one claim key
  that approves a `VERIFY` frame if the key signed the transaction and otherwise behaves like an EOA.
  `test/yul/FrameAccountHarness.yul` is its harness (differs only in the `frame opcodes` block),
  `test/mocks/MockFrame.sol` its mock of `TXPARAM`, `FRAMEPARAM` and `HASCLAIM`, `test/FrameAccount.t.sol` its tests.
- `src/FrameSignerFactory.sol`: CREATE2 deployment of signers. `src/generated/FrameSignerCode.sol` embeds the Yul
  creation code and is generated, do not edit it.
- `src/FrameAccountFactory.sol`: the same for accounts (no storage), with `src/generated/FrameAccountCode.sol` and
  `test/FrameAccountFactory.t.sol`.
- `test/`: forge tests (`SafeIntegration.t.sol` runs a Safe v1.5.0 with harness signers as owners),
  `test/yul/FrameSignerHarness.yul` (test double of the signer), `test/mocks/MockClaims.sol`.
- `script/check-harness.sh`: checks that each harness differs from its production object only in the marked block
  (`hasClaim` for the signer, `frame opcodes` for the account).
- `script/gen-creation-code.sh`: regenerates the files in `src/generated/` from the compiled Yul objects.
- `docs/frame-transactions.md`: notes on the parts of EIP-8141 this project uses.
- `client/`: TypeScript frame transaction client (Node 22, viem, vitest).
- `script/DeployDevnet.s.sol`: deploys Safe v1.5.0 and both factories to the devnet (writes `deployments/devnet.json`).
- `client/src/proof.ts`, `client/src/leanSphincs.ts`: leanSPHINCS proof frames (`leanSphincsProofFrame`) and signer
  (`leanSphincsSigner`, `signLeanSphincsProof`) in the devnet format (`docs/frame-transactions.md`). Uses the beta
  dependency `@kevaundray/lean-pq` `0.23.0-beta.3`, pinned exactly.
- `client/src/frameAccount.ts`: helpers for `FrameAccount` senders: CREATE2 address prediction
  (`frameAccountAddress`), factory ABI and deploy calldata, `VERIFY` and deploy frames (the `VERIFY` gas limit is
  measured on the devnet, the deploy frame's gas limits are estimates).
- `client/scripts/e2e.ts`: end-to-end run on the devnet (`npm run e2e` in `client/`, see `docs/devnet.md`).
- `client/scripts/frameAccount.ts`: end-to-end run of `FrameAccount` senders on the devnet (`npm run e2e:account` in
  `client/`, see `docs/devnet.md`).
- `client/scripts/benchmark.ts`: gas benchmark against an ECDSA owner on the devnet (`npm run benchmark`, results in `docs/gas.md`).
- `client/scripts/benchmarkAccount.ts`: gas benchmark of a `FrameAccount` against an EOA (`npm run benchmark:account`, `docs/gas.md`).
- `devnet/`: Kurtosis scripts for a local network with frame transaction support (`docs/devnet.md`).
- `docs/devnet.md`, `docs/gas.md`: the devnet and the gas benchmark.
- `.github/`: CI workflow, its action lockfile (`workflows/actions.lock`) and pull request template.

## Commands

Requires [Foundry](https://book.getfoundry.sh/). Clone with `--recurse-submodules` or run
`git submodule update --init --recursive`.

```sh
forge build --sizes   # compile
forge test -vvv       # run tests
forge fmt             # format (CI runs `forge fmt --check`)
```

`script/check-harness.sh` runs the harness check and `script/gen-creation-code.sh` regenerates the embedded creation
code (run it after every change to `src/FrameSigner.yul`; CI fails if the checked-in file is stale).

Client (`client/`, Node 22):

```sh
cd client && npm ci
npm run lint && npm run typecheck && npm test
npm run e2e         # end to end on the devnet, needs a deployment (below)
npm run e2e:account # end to end of FrameAccount senders on the devnet, see docs/devnet.md
npm run benchmark   # gas benchmark on the devnet, see docs/gas.md
npm run benchmark:account  # FrameAccount against an EOA, see docs/gas.md
```

Devnet (needs Docker and Kurtosis, see `docs/devnet.md`): `devnet/start.sh`, `devnet/status.sh`, `devnet/stop.sh`.
End to end: deploy with `forge script script/DeployDevnet.s.sol` (flags in the walk-through in `docs/devnet.md`), then
`npm run e2e` (or `e2e:account`) in `client/`. The devnet runs, e2e and benchmark are local only, not part of CI.

## Conventions

- One purpose per pull request, small enough to review in one sitting (about 300 changed lines, excluding
  dependencies and generated files). Larger work is planned as an epic under `epics/`
  (`epics/<yyyy_mm_dd>_<name>.md`) and implemented one phase per PR.
- Fill in `.github/pull_request_template.md` for every PR and name the epic and phase if there is one.
- Commit messages: `[Component] Short imperative summary`, for example `[Frame Signer 1] Set up Foundry project`.
- Solidity: format with `forge fmt`, test files end in `.t.sol`.
- Solc cannot emit EIP-8141 opcodes. Code that needs one is written as a standalone Yul object that wraps the opcode
  in a single function using `verbatim`.
- GitHub Actions are pinned in `.github/workflows/actions.lock` (generated by
  [`gh actions-lock`](https://gh.io/actions-lockfile), checked in CI with `gh actions-lock --verify`). After changing a
  `uses:` line, run `gh actions-lock` and commit the updated lockfile. Do not edit the lockfile by hand.

## Testing strategy for unsupported opcodes

Foundry's EVM does not know `HASCLAIM`: executing `0xb4` halts. The tests therefore:

- Test a harness object (`test/yul/FrameSignerHarness.yul`) that is identical to the production Yul object except
  for the `hasClaim` function, which reads a claim set from a mock contract with `staticcall`. A CI script checks that
  the two files differ only inside the marked `hasClaim` block.
- Forge compiles all Yul files with the same settings in one solc run, which solc rejects for more than one file. So
  `foundry.toml` compiles the harness with `via_ir` (no effect on Yul) through `compilation_restrictions`. Tests read
  `out/*.yul/FrameSigner.json` directly, because `vm.getCode` cannot parse the null ABI of Yul artifacts.
- Check that the production bytecode contains `0xb4` where expected, and that it halts in revm.
- Test the positive path against real `HASCLAIM` only on the devnet end to end.
- TODO: once Foundry supports EIP-8141, test the production signer in Foundry (see `test/SafeIntegration.t.sol`).

## Links

- [EIP-8141](https://eips.ethereum.org/EIPS/eip-8141) and [docs/frame-transactions.md](docs/frame-transactions.md)
- [Local devnet](docs/devnet.md) and [gas benchmark](docs/gas.md)
- [Safe smart account](https://github.com/safe-fndn/safe-smart-account)

## Open follow-ups

- Foundry has no EIP-8141 support, so the production signer is only tested end to end on the devnet.
- Nethermind stalls at the Heze fork on the devnet and reth is the default; the genesis patch for EIP-8483 can go
  once client and genesis generator agree (`docs/devnet.md`, Known issues).
- The devnet can reject valid frame transactions shortly after it starts (`validation prefix execution failed`), and
  the mempool fee rule is unchecked (`docs/devnet.md`).
- `docs/gas.md` leaves 9000 gas of the SENDER frame (frame transport against a regular transaction) unexplained.
- Deploying a `FrameAccount` in its own first frame transaction (self-paying) is rejected by the public mempool
  (`verification gas budget exceeded`); retry if the mempool rules allow it later (`docs/devnet.md`).
- All verifier addresses, the opcode and gas costs are provisional and follow the EIP drafts.
