# Safe Frame Signer

A [Safe](https://github.com/safe-fndn/safe-smart-account) owner that does no signature verification in EVM code.

A signature over the Safe transaction hash sits in a proof frame of an [EIP-8141](https://eips.ethereum.org/EIPS/eip-8141)
frame transaction, where the protocol verifies it. The owner contract, `FrameSigner`, is an ERC-1271 signer that only
checks whether the transaction proves the claim `(verifier, key, safeTxHash)`, using the `HASCLAIM` (`0xb4`)
instruction. It works with an unmodified Safe v1.5.0.

## Status

Complete as a prototype on a local devnet: the `FrameSigner` Yul contract and its factory (tested against Safe v1.5.0
with a harness, because Foundry does not support `HASCLAIM`), a TypeScript frame transaction client, a devnet with
frame transactions, an end-to-end run and a gas benchmark. The EIP is a draft, so opcodes, verifier addresses and gas
costs are provisional. Open follow-ups are listed in [AGENTS.md](AGENTS.md#open-follow-ups).

## How it works

The owner of the Safe is a `FrameSigner` for a claim key `(verifier, key)`, for example `(SECP256K1_VERIFIER, address)`.
A frame transaction carries the owner's signature in a proof frame, and the Safe transaction in a `SENDER` frame:

| # | Mode   | Target               | Purpose |
|---|--------|----------------------|---------|
| 0 | PROOF  | `SECP256K1_VERIFIER` | owner's signature over the Safe transaction hash |
| 1 | PROOF  | `SECP256K1_VERIFIER` | relayer's signature over the canonical signature hash |
| 2 | VERIFY | relayer EOA          | approves execution and payment |
| 3 | SENDER | Safe                 | `execTransaction(…)` with an empty contract signature for the `FrameSigner` |

Safe calls `isValidSignature` on the `FrameSigner`, which answers `HASCLAIM(verifier, key, safeTxHash)`. See
[AGENTS.md](AGENTS.md#design) for the design decisions.

## Quick start

Requires [Foundry](https://book.getfoundry.sh/).

```sh
git clone --recurse-submodules https://github.com/rmeissner/safe-frame-signer
cd safe-frame-signer
forge build
forge test
```

Local devnet with frame transaction support (needs Docker and [Kurtosis](https://docs.kurtosis.com/install/)):

```sh
devnet/start.sh   # writes devnet/.env with RPC_URL, CHAIN_ID and a prefunded PRIVATE_KEY
devnet/status.sh
devnet/stop.sh
```

Deploy Safe and the factory to the devnet and run the end-to-end flow (a Safe transaction authorized only by a proof
frame):

```sh
. devnet/.env && forge script script/DeployDevnet.s.sol --rpc-url $RPC_URL --private-key $PRIVATE_KEY \
  --broadcast --slow --gas-estimate-multiplier 1000
cd client && npm ci && npm run e2e
```

See [docs/devnet.md](docs/devnet.md).

The TypeScript frame transaction client lives in `client/` (Node 22): `npm ci && npm test`.

## Documentation

- [Frame transaction notes](docs/frame-transactions.md)
- [Local devnet](docs/devnet.md)
- [Gas benchmark](docs/gas.md)
- [AGENTS.md](AGENTS.md): layout, commands and conventions
- [EIP-8141](https://eips.ethereum.org/EIPS/eip-8141)

## License

See [LICENSE](LICENSE).
