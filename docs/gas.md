# Gas benchmark

The same Safe transfer (0.1 ETH to a fresh address), authorized four ways. All Safes are Safe v1.5.0 with one owner
and threshold 1, and each was warmed up with one transfer, so the Safe nonce and storage slots are non-zero when
measured.

| Variant | Transport | Owner authorization |
|---------|-----------|---------------------|
| A | frame tx: PROOF (owner), PROOF (relayer), VERIFY, SENDER | `FrameSigner`: owner proof frame, `HASCLAIM` in `isValidSignature` |
| B | frame tx: PROOF (relayer), VERIFY, SENDER | EOA: static ECDSA signature, `ecrecover` in the Safe |
| C | regular EIP-1559 transaction from the relayer | EOA: static ECDSA signature, `ecrecover` in the Safe |
| D | frame tx: PROOF (owner), PROOF (relayer), VERIFY, SENDER | `FrameSigner` with a leanSPHINCS key (`LEANSPHINCS_VERIFIER`, 5646-byte signature), `HASCLAIM` in `isValidSignature` |

B has the same transport as A, so A against B isolates the owner authorization. D has the same structure as A with a post-quantum key. C is the status quo.

## Results

Measured on the local devnet (see "Versions"), median of 3 runs per variant. Gas units.

| Variant | Total | Non-frame (intrinsic) | PROOF + VERIFY frames | SENDER frame / execution | `execTransaction` calldata |
|---------|------:|----------------------:|----------------------:|-------------------------:|---------------------------:|
| A FrameSigner, frame tx | 259281 | 20092 | 6300 | 232889 | 2736 |
| B EOA, frame tx | 255927 | 18097 | 3200 | 234630 | 3136 |
| C EOA, EIP-1559 tx | 249766 | 24136 | 0 | 225630 | 3136 |
| D FrameSigner leanSPHINCS, frame tx | 606524 | 349135 | 24500 | 232889 | 2736 |

- Frame gas per frame, D: 21300 (owner PROOF, leanSPHINCS), 3100 (relayer PROOF), 100 (VERIFY), 232889 (SENDER, the
  same as A). A: 3100 (owner PROOF), 3100 (relayer PROOF), 100 (VERIFY), 232889 (SENDER). B: 3100, 100,
  234630. A proof frame is charged its full execution gas limit; the client sets it to the exact need of a
  `SECP256K1_VERIFIER` proof frame, 3000 for the verifier plus 100 for the warm access to the verifier address (on the
  devnet, 3099 is rejected and 3100 is accepted).
- The node's frame receipts split the SENDER frame into `executionGasUsed` / `stateGasUsed`: A 49289 / 183600, B
  51030 / 183600. The regular receipt of C has no such fields.
- Non-frame gas is the total minus the sum of the frame gas. For C, "execution" is the total minus 21000 and the
  calldata gas (4 per zero byte, 16 per other byte), which assumes the EIP-7623 floor does not apply.
- Transaction size: A 937 bytes, B 743 bytes, D 6556 bytes (serialized frame transactions), C 484 bytes of calldata.
- A to C were measured again for this table; they are unchanged except for the random-byte noise described next.
- Determinism: frame gas was identical in every run. The total of a run can differ by a multiple of 12 gas (for example
  B: 255903, 255927 and 255915 in the three runs of the last measurement): the recipient and signatures are random, and a zero byte costs 4 gas against 16 for
  others, so the number of zero bytes changes the intrinsic gas. The table shows the usual value (for B the first of the three).

### Deployment

Measured in the same runs (3 deployments each). The `FrameSigner` deployment (the same code for either verifier) was identical every time; the Safe proxy
creation varies by multiples of 12 gas with the zero bytes of its random salt nonce.

| Deployment | Gas used |
|------------|---------:|
| `FrameSignerFactory.deploy` (FrameSigner, runtime code 502 bytes) | 987315 |
| `SafeProxyFactory.createProxyWithNonce` (Safe with one owner) | 1176533 to 1176557 |
| EOA owner | none (0) |

The receipts of these regular transactions expose no execution / state gas split, so the table does not give one.
A Safe owned by an EOA needs no owner deployment. The `FrameSigner` is deployed once per key, and that costs about
84% of creating a Safe proxy.

## Variant D: where 606524 gas come from

D is the same Safe transfer as A with a leanSPHINCS owner. It costs 347243 gas more than A (2.3 times), and the
difference is not the proof frame's execution gas (18200 more: 21300 against 3100) but the calldata: the owner proof
frame carries 5746 bytes (`keccak256(pk)` 32, `msg` 32, `pk` 36, signature 5646) against 129 for secp256k1. The
whole transaction is 6556 bytes.

### How the node prices frame data

The node does not charge the 4/16 (zero/non-zero byte) calldata gas of a regular transaction at the floor, and it
does not use the 10/40 EIP-7623 floor either. Measured on this devnet (with probe transactions that only changed the
data of a SENDER frame, and with the leanSPHINCS proof frame at limits 21300 and 30000):

- Frame data is priced per byte, 64 gas, **independent of whether the byte is zero**, in the floor: 1000 zero bytes and
  1000 `0xff` bytes added exactly 64000 each, 100, 200 and 300 bytes added 6400 each time.
- The transaction pays `state gas + max(standard cost, floor)`:
  - standard cost = `12000 + 475 per frame + 4 per zero / 16 per non-zero byte of frame data + execution gas of the frames`
  - floor = `12000 + 475 per frame + 64 per byte of frame data`
  - state gas (EIP-8037) is the `stateGasUsed` of the SENDER receipt and is added on top.
- The constants 12000 and 475 were fitted on the probes, not taken from a specification; the 4/16 and 64 rates are
  measured as described. The model predicts D exactly. For A and B it is 12 to 24 gas below the measurement, which is
  within the noise of zero bytes in random data described above.

`npm run benchmark` prints this model next to the measured total for each frame variant. The standard 4/16 and the
EIP-7623 10/40 prices did not match: for A the 4/16 intrinsic of the serialized transaction would be 29332 and the
10/40 floor 41830, against a measured non-frame gas of 20092, and for D 118960 and 265900 against 349135.

### D, step by step

| Part | Gas |
|------|----:|
| Frame data, floor: 6391 bytes x 64 (owner proof frame 5746, relayer proof frame 129, SENDER frame 516) | 409024 |
| Fixed: 12000 + 4 frames x 475 | 13900 |
| **Floor** | 422924 |
| State gas (SENDER frame: the new recipient account and the like) | 183600 |
| **Total** | **606524** |

- The standard cost of D is only 183561 (`13900 + 4 x 532 + 16 x 5859` for the data, plus 73789 execution gas: 21300 +
  3100 + 100 + 49289). The floor is 239363 higher, so the floor binds and **absorbs all execution gas**. The frame
  gas of the proof frame therefore does not show in the total: an earlier smoke transaction with a leanSPHINCS proof
  frame cost the same at proof gas limits 21300 and 30000, and the probes here show the same (389900 both times).
- Without the floor, D would cost 183561 + 183600 = 367161, which is 1.4 times A.
- Of the floor, the owner proof frame's data is 367744 (5746 x 64), 87% of the total of D minus the state gas
  (and 60.6% of the total).
- Non-frame gas in the table (349135) is the total minus the sum of the frame gas (257389). It is not an intrinsic
  cost in D, because it includes the execution gas hidden by the floor.
- The first transfer of a Safe (nonce 0) from the phase 2 end-to-end run cost 704444 gas, with frame gas 21300 /
  3100 / 100 / 330809. The floor and the fixed part are the same as above; the SENDER frame has 97920 more state
  gas (nonce and other zero-to-non-zero storage writes, 281520 in total), and the total is `floor + state gas`: 422924 +
  281520 = 704444. The 330809 of the SENDER frame is 281520 state gas plus the same 49289 execution gas.

## Comparison with the EVM verifier `LeanSphincs.sol`

Not measured here. The numbers below are quoted from
[ethereum/lean-sphincs](https://github.com/ethereum/lean-sphincs) at commit
`2996a489792e249af4c2b0d4fff32a4d3b257fce`, README and
[`evm/gas.json`](https://github.com/ethereum/lean-sphincs/blob/2996a489792e249af4c2b0d4fff32a4d3b257fce/evm/gas.json):

- README: "EVM execution <= 82,952 gas, any input (warm call; +2,500 cold; 812 Keccak-256 calls)" and "EVM calldata
  390,040 gas floor (after Glamsterdam; absorbs execution)".
- `gas.json`: `execution_gas` 82952, `signature_bytes` 5646, `calldata_bytes` 5860, `hash_calls` 812.

| | Protocol proof frame (measured here) | `LeanSphincs.sol` (quoted, not measured) |
|---|---:|---:|
| Verification execution gas | 21300 (21200 verifier + 100 warm access) | 82952 (warm) |
| Signature bytes | 5646 | 5646 |
| Calldata / frame data | 5746 bytes | 5860 bytes |
| Calldata floor | 367744 (5746 x 64, measured rate) | 390040 (README) |

- The execution gas of the protocol verifier is about a quarter of the EVM verifier's (21300 against 82952), but in
  both cases the calldata floor is larger than the execution gas and absorbs it, so the verification cost seen by a
  user is the data: about 368000 gas for the protocol proof frame and 390000 for the EVM verifier. The 64 gas per byte
  rate of this devnet is the same order as the Glamsterdam floor the README quotes (5860 x 64 = 375040, and the README's
  390040 is 15000 higher; that difference is not explained here).
- The proof frame data has 114 bytes less than the calldata of `LeanSphincs.sol` (5746 against 5860).
- The total of a transaction verified by `LeanSphincs.sol` is not known and is not estimated here; only the
  verification part is compared.
- Both are expensive because of the 5646-byte signature. The protocol verifier does not change that: it removes
  the 82952 gas of execution, which the floor absorbed anyway.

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
- D costs 347243 more than A. With the calldata priced at the 64 gas floor, the 5746-byte proof frame costs about
  367744 gas, whatever the verifier's execution gas is (see "Variant D"). A leanSPHINCS owner is 2.3 times A
  and 2.4 times C in total gas, and 6556 bytes against 937 and 484.
- Only one-owner Safes were measured. With more owners, each FrameSigner owner adds a proof frame (3100 gas plus 129 bytes of frame data), each EOA owner adds
  an `ecrecover` and 65 bytes of calldata.

## FrameAccount against an EOA

The same ETH transfer (0.1 ETH to a fresh address) from a sender that is a `FrameAccount` (a contract that authorizes
frame transactions, see [frame-transactions.md](frame-transactions.md)) and from an EOA. Each sender was warmed up with
one transfer. Median of 3 runs; `npm run benchmark:account`.

| Variant | Transport | Sender authorization |
|---------|-----------|----------------------|
| E | frame tx: PROOF (secp256k1), VERIFY (target null), SENDER | EOA with default code |
| F | frame tx: PROOF (secp256k1), VERIFY (`frameAccountVerifyFrame`), SENDER | `FrameAccount` with a secp256k1 key |
| G | frame tx: PROOF (leanSPHINCS), VERIFY, SENDER | `FrameAccount` with a leanSPHINCS key |
| H | regular EIP-1559 transaction | EOA |

| Variant | Total | Non-frame (intrinsic) | PROOF / VERIFY / SENDER frame gas | SENDER execution / state gas | Tx bytes |
|---------|------:|----------------------:|----------------------------------:|-----------------------------:|---------:|
| E EOA, frame tx | 210761 | 20961 | 3100 / 100 / 186600 | 3000 / 183600 | 261 |
| F FrameAccount secp256k1, frame tx | 211022 | 20961 | 3100 / 361 / 186600 | 3000 / 183600 | 261 |
| G FrameAccount leanSPHINCS, frame tx | 568976 | 360715 | 21300 / 361 / 186600 | 3000 / 183600 | 5881 |
| H EOA, EIP-1559 tx | 204600 | 204600 | none | none | 123 |

Totals were identical in all 3 runs of every variant. Non-frame gas is the total minus the sum of the frame gas. For H
it is the whole transaction: 21000 plus the 183600 state gas of the new recipient account. Transaction size: serialized
frame transaction (E to G) or signed regular transaction (H).

### Deployment

A `FrameAccount` is deployed once per key with `FrameAccountFactory.deploy`, by a third account (the relayer) in a
regular transaction. 3 deployments with fresh keys:

| Deployment | Gas used |
|------------|---------:|
| `FrameAccountFactory.deploy` (FrameAccount, runtime code 288 bytes) | 659502 (identical in all runs) |
| EOA | none (0) |

For comparison, `FrameSignerFactory.deploy` costs 987315 (runtime code 502 bytes) and a Safe proxy about 1176533.

### Analysis

- The account costs 261 gas more than an EOA (F against E, +0.12%). The only difference is the VERIFY frame: 361 gas
  for the account (the `FrameAccount` code runs `HASCLAIM` and approves) against 100 for the EOA's default code. The
  intrinsic gas is the same (20961), because the transactions are the same size (261 bytes), and so is the SENDER
  frame.
- Frame transport against a regular transfer (E against H): 6161 gas (+3.0%). The two frames PROOF (3100) and VERIFY
  (100) are 3200, the SENDER frame has 3000 execution gas that H has not (not investigated), and the intrinsic gas
  is 39 lower (20961 against 21000).
- G costs 357954 more than F (2.7 times) and 5881 bytes against 261. As in variant D, most of it is the proof frame
  data (5746 bytes, 5617 more than F's 129): 339754 more non-frame (intrinsic) gas, priced as described in "How the
  node prices frame data". The rest is the proof frame's execution gas (21300 against 3100, 18200 more). The VERIFY
  frame costs the same 361 as in F.
- The deployment (659502 gas) is one-off, not per transaction, and is paid by a third account. The account still
  needs ETH before its first transaction, because it pays for its own transactions.
- These numbers say nothing about mainnet costs: gas schedule, state gas and verifier gas are provisional on this
  devnet.

## Reproduce

Start the devnet and deploy as described in [devnet.md](devnet.md), then:

```sh
cd client && npm ci && npm run benchmark
```

The script reads `devnet/.env` and `deployments/devnet.json` like the e2e script and prints the tables above (plus
the per-frame gas, the SENDER receipt fields and the data pricing model of "Variant D" for each frame variant). It needs about 6 minutes (a block takes 6 s) and spends a few ETH of
the prefunded account on the Safes and the transfers.

`npm run benchmark:account` does the same for "FrameAccount against an EOA" (it needs the `frameAccountFactory` of the
deployment, about 3 minutes, 6 ETH).

## Versions

Measured on 2026-12-11 with `ethpandaops/reth:hegota-devnet-0` (`reth/v2.12.1-5f26a52`),
`ethpandaops/teku:hegota-devnet-0`, genesis generator 6.2.12, ethereum-package `77cbfbb`, Kurtosis 1.23.0. Client:
viem 2.58.11 (via `client/`), Safe v1.5.0, solc 0.8.30 (`FrameSigner` is a Yul object, see AGENTS.md).
