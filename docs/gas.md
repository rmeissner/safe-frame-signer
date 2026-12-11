# Gas benchmark

The same Safe transfer (0.1 ETH to a fresh address), authorized three ways. All Safes are Safe v1.5.0 with one owner
and threshold 1, and each was warmed up with one transfer, so the Safe nonce and storage slots are non-zero when
measured.

| Variant | Transport | Owner authorization |
|---------|-----------|---------------------|
| A | frame tx: PROOF (owner), PROOF (relayer), VERIFY, SENDER | `FrameSigner`: owner proof frame, `HASCLAIM` in `isValidSignature` |
| B | frame tx: PROOF (relayer), VERIFY, SENDER | EOA: static ECDSA signature, `ecrecover` in the Safe |
| C | regular EIP-1559 transaction from the relayer | EOA: static ECDSA signature, `ecrecover` in the Safe |

B has the same transport as A, so A against B isolates the owner authorization. C is the status quo.

## Results

Measured on the local devnet (see "Versions"), median of 3 runs per variant. Gas units.

| Variant | Total | Non-frame (intrinsic) | PROOF + VERIFY frames | SENDER frame / execution | `execTransaction` calldata |
|---------|------:|----------------------:|----------------------:|-------------------------:|---------------------------:|
| A FrameSigner, frame tx | 259281 | 20092 | 6300 | 232889 | 2736 |
| B EOA, frame tx | 255927 | 18097 | 3200 | 234630 | 3136 |
| C EOA, EIP-1559 tx | 249766 | 24136 | 0 | 225630 | 3136 |

- Frame gas per frame, A: 3100 (owner PROOF), 3100 (relayer PROOF), 100 (VERIFY), 232889 (SENDER). B: 3100, 100,
  234630. A proof frame is charged its full execution gas limit; the client sets it to the exact need of a
  `SECP256K1_VERIFIER` proof frame, 3000 for the verifier plus 100 for the warm access to the verifier address (on the
  devnet, 3099 is rejected and 3100 is accepted).
- The node's frame receipts split the SENDER frame into `executionGasUsed` / `stateGasUsed`: A 49289 / 183600, B
  51030 / 183600. The regular receipt of C has no such fields.
- Non-frame gas is the total minus the sum of the frame gas. For C, "execution" is the total minus 21000 and the
  calldata gas (4 per zero byte, 16 per other byte), which assumes the EIP-7623 floor does not apply.
- Transaction size: A 937 bytes, B 743 bytes (serialized frame transactions), C 484 bytes of calldata.
- Determinism: frame gas was identical in every run. The total of a run can differ by a multiple of 12 gas (for example
  B: 255915 once in 3 runs): the recipient and signatures are random, and a zero byte costs 4 gas against 16 for
  others, so the number of zero bytes changes the intrinsic gas. The table shows the usual value.

### Deployment

Measured in the same runs (3 deployments each). The `FrameSigner` deployment was identical every time; the Safe proxy
creation varies by multiples of 12 gas with the zero bytes of its random salt nonce.

| Deployment | Gas used |
|------------|---------:|
| `FrameSignerFactory.deploy` (FrameSigner, runtime code 502 bytes) | 987315 |
| `SafeProxyFactory.createProxyWithNonce` (Safe with one owner) | 1176533 to 1176557 |
| EOA owner | none (0) |

The receipts of these regular transactions expose no execution / state gas split, so the table does not give one.
A Safe owned by an EOA needs no owner deployment. The `FrameSigner` is deployed once per key, and that costs about
84% of creating a Safe proxy.

## Analysis

- A costs 3354 gas more than B (+1.3%), and 9515 more than C (+3.8%). B costs 6161 more than C (+2.5%).
- A against B: the owner proof frame costs 3100 (its full limit, see above), the larger transaction
  adds 1995 intrinsic gas (194 more bytes), and the SENDER frame is 1741 cheaper (49289 against 51030 execution
  gas). The last part is the owner check: a `STATICCALL` to the `FrameSigner` that executes `HASCLAIM` is cheaper
  than `ecrecover` plus the Safe's signature handling, and the dynamic signature has fewer non-zero calldata bytes
  (calldata gas 2736 against 3136). So 3100 + 1995 - 1741 = 3354: the proof frame and its bytes are the whole cost of the approach, and the EVM part
  is slightly cheaper than ECDSA.
- B against C is the cost of the frame transport on this devnet: the relayer's PROOF (3100) and VERIFY (100) frames
  and a SENDER frame that is 9000 more than C's execution, minus 6039 less intrinsic gas than a regular transaction
  (18097 against 24136). The 9000 was not investigated and is not explained here.
- The cost of A over B is a fixed 3100 per proof frame plus its bytes, independent of what the Safe does. These numbers do not say
  anything about mainnet costs: the devnet gas schedule (including state gas, EIP-8037) and the verifier gas are
  provisional, and the proof frame cost may change.
- Only one-owner Safes were measured. With more owners, each FrameSigner owner adds a proof frame (3100 gas plus 129 bytes of frame data), each EOA owner adds
  an `ecrecover` and 65 bytes of calldata.

## Reproduce

Start the devnet and deploy as described in [devnet.md](devnet.md), then:

```sh
cd client && npm ci && npm run benchmark
```

The script reads `devnet/.env` and `deployments/devnet.json` like the e2e script and prints the tables above (plus
the per-frame gas and the SENDER receipt fields). It needs about 3 minutes (a block takes 6 s) and spends a few ETH of
the prefunded account on the Safes and the transfers.

## Versions

Measured on 2026-12-11 with `ethpandaops/reth:hegota-devnet-0` (`reth/v2.12.1-5f26a52`),
`ethpandaops/teku:hegota-devnet-0`, genesis generator 6.2.12, ethereum-package `77cbfbb`, Kurtosis 1.23.0. Client:
viem 2.58.11 (via `client/`), Safe v1.5.0, solc 0.8.30 (`FrameSigner` is a Yul object, see the epic and AGENTS.md).
