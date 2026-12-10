# AGENTS.md

## Overview

Safe Frame Signer is a Safe owner that does no signature verification in EVM code. A signature over the Safe
transaction hash is verified by the protocol in an [EIP-8141](https://eips.ethereum.org/EIPS/eip-8141) proof frame.
The owner contract (`FrameSigner`, an ERC-1271 signer) only asks whether the transaction proves the claim
`(verifier, key, safeTxHash)` with the `HASCLAIM` (`0xb4`) instruction. It works with an unmodified Safe v1.5.0.

The project is built in phases, described in the epic `epics/2026_12_10_frame_signer.md`. Read the epic for the
architecture decisions and for what is implemented in which phase.

## Layout

Implemented:

- `foundry.toml`, `remappings.txt`: Foundry configuration (solc 0.8.30, evm `prague`).
- `lib/`: git submodules `forge-std` and `safe-smart-account` (pinned to `v1.5.0`).
- `src/FrameSigner.yul`, `src/interfaces/IFrameSigner.sol`, `src/libraries/FrameConstants.sol`: the signer.
- `test/`: forge tests, `test/yul/FrameSignerHarness.yul` (test double of the signer), `test/mocks/MockClaims.sol`.
- `script/check-harness.sh`: checks that the harness differs from the signer only in the `hasClaim` block.
- `docs/frame-transactions.md`: notes on the parts of EIP-8141 this project uses.
- `devnet/`: Kurtosis scripts for a local network with frame transaction support (`docs/devnet.md`).
- `epics/`: epic plans (one file per epic, removed in the epic's last phase).
- `.github/`: CI workflow and pull request template.

Planned (added by later phases of the epic):

- `src/FrameSignerFactory.sol`, `script/` forge scripts
- `client/`: TypeScript frame transaction client (Node 22, viem, vitest)

## Commands

Requires [Foundry](https://book.getfoundry.sh/). Clone with `--recurse-submodules` or run
`git submodule update --init --recursive`.

```sh
forge build --sizes   # compile
forge test -vvv       # run tests
forge fmt             # format (CI runs `forge fmt --check`)
```

`script/check-harness.sh` runs the harness check (CI runs it too).

Devnet (needs Docker and Kurtosis, see `docs/devnet.md`): `devnet/start.sh`, `devnet/status.sh`, `devnet/stop.sh`.
Client commands are planned (phase 5) and not available yet.

## Conventions

- One purpose per pull request, small enough to review in one sitting (about 300 changed lines, excluding
  dependencies and generated files). Larger work is planned as an epic under `epics/`
  (`epics/<yyyy_mm_dd>_<name>.md`) and implemented one phase per PR.
- Fill in `.github/pull_request_template.md` for every PR and name the epic and phase.
- Commit messages: `[Component] Short imperative summary`, for example `[Frame Signer 1] Set up Foundry project`.
- Solidity: format with `forge fmt`, test files end in `.t.sol`.
- Solc cannot emit EIP-8141 opcodes. Code that needs one is written as a standalone Yul object that wraps the opcode
  in a single function using `verbatim`.

## Testing strategy for unsupported opcodes

Foundry's EVM does not know `HASCLAIM`: executing `0xb4` halts. The plan is therefore:

- Test a harness object (`test/yul/FrameSignerHarness.yul`) that is identical to the production Yul object except
  for the `hasClaim` function, which reads a claim set from a mock contract with `staticcall`. A CI script checks that
  the two files differ only inside the marked `hasClaim` block.
- Forge compiles all Yul files with the same settings in one solc run, which solc rejects for more than one file. So
  `foundry.toml` compiles the harness with `via_ir` (no effect on Yul) through `compilation_restrictions`. Tests read
  `out/*.yul/FrameSigner.json` directly, because `vm.getCode` cannot parse the null ABI of Yul artifacts.
- Check that the production bytecode contains `0xb4` where expected, and that it halts in revm.
- Test the positive path against real `HASCLAIM` only on the devnet end to end.

## Links

- [EIP-8141](https://eips.ethereum.org/EIPS/eip-8141) and [docs/frame-transactions.md](docs/frame-transactions.md)
- [Epic plan](epics/2026_12_10_frame_signer.md)
- [Safe smart account](https://github.com/safe-fndn/safe-smart-account)
