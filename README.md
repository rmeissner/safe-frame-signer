# Safe Frame Signer

A [Safe](https://github.com/safe-fndn/safe-smart-account) owner that does no signature verification in EVM code.

A signature over the Safe transaction hash sits in a proof frame of an [EIP-8141](https://eips.ethereum.org/EIPS/eip-8141)
frame transaction, where the protocol verifies it. The owner contract, `FrameSigner`, is an ERC-1271 signer that only
checks whether the transaction proves the claim `(verifier, key, safeTxHash)`, using the `HASCLAIM` (`0xb4`)
instruction. It works with an unmodified Safe v1.5.0.

## Status

Under development, in phases described in [epics/2026_12_10_frame_signer.md](epics/2026_12_10_frame_signer.md). Done
so far: the Foundry project, the local devnet, the `FrameSigner` contract and its factory with Safe integration tests,
and the encoding part of a TypeScript client. Planned: the rest of the client and an end-to-end flow.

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

See [docs/devnet.md](docs/devnet.md).

The TypeScript frame transaction client lives in `client/` (Node 22): `npm ci && npm test`.

## Documentation

- [Frame transaction notes](docs/frame-transactions.md)
- [Local devnet](docs/devnet.md)
- [AGENTS.md](AGENTS.md): layout, commands and conventions
- [EIP-8141](https://eips.ethereum.org/EIPS/eip-8141)

## License

See [LICENSE](LICENSE).
