# Local devnet

A private network with [EIP-8141](https://eips.ethereum.org/EIPS/eip-8141) frame transactions, run with
[Kurtosis](https://docs.kurtosis.com/) and the [ethpandaops/ethereum-package](https://github.com/ethpandaops/ethereum-package).
It follows the [hegota-devnet-0 spec](https://notes.ethereum.org/@ethpandaops/hegota-devnet-0): one reth
(`ethpandaops/reth:hegota-devnet-0`) and one Teku (`ethpandaops/teku:hegota-devnet-0`) node,
`gloas_fork_epoch: 0` and `heze_fork_epoch: 1`. The spec uses Lighthouse, but `ethpandaops/lighthouse:hegota-devnet-0`
is not published (Teku, Lodestar and Prysm have the tag). The EL activates Bogota (frame transactions) at the Heze
epoch, so the chain supports frames from slot 32 (192 s with the 6 s slots used here).

## Prerequisites

- [Docker](https://docs.docker.com/engine/install/) with a running daemon, about 4 GB of free memory. Podman does not
  work, see "Known issues".
- [Kurtosis CLI](https://docs.kurtosis.com/install/), for example on Linux:
  `echo "deb [trusted=yes] https://apt.fury.io/kurtosis-tech/ /" | sudo tee /etc/apt/sources.list.d/kurtosis.list && sudo apt update && sudo apt install kurtosis-cli`,
  or `brew install kurtosis-tech/tap/kurtosis-cli` on macOS.
- `curl` and `jq`.

## Usage

```sh
devnet/start.sh    # start the network, wait for the fork, write devnet/.env
devnet/status.sh   # print RPC URL, chain id, head and fork block
devnet/stop.sh     # remove the enclave and devnet/.env
```

`devnet/.env` (git-ignored) holds:

| Variable      | Value |
|---------------|-------|
| `RPC_URL`     | Host URL of the execution client JSON-RPC (port chosen by Kurtosis, so it changes with every start) |
| `CHAIN_ID`    | Chain id from `eth_chainId` |
| `PRIVATE_KEY` | First prefunded account (`0x8943545177806ED17B9F23F0a21ee5948eCaa776`) of the package's [default prefunded accounts](https://github.com/ethpandaops/ethereum-package/blob/main/src/prelaunch_data_generator/genesis_constants/genesis_constants.star). It is public, use it on the devnet only |

## End-to-end walk-through

Safe v1.5.0 and a `FrameSigner` as its only owner, with a transaction authorized by a proof frame only.

```sh
devnet/start.sh                                  # 1. start the devnet, wait for the fork, writes devnet/.env
. devnet/.env                                    # 2. RPC_URL, CHAIN_ID, PRIVATE_KEY
forge script script/DeployDevnet.s.sol --rpc-url $RPC_URL --private-key $PRIVATE_KEY \
  --broadcast --slow --gas-estimate-multiplier 1000   # 3. deploy, writes deployments/devnet.json (git-ignored)
cd client && npm ci && npm run e2e               # 4. run the flow
```

Step 3 deploys the Safe singleton, `SafeProxyFactory`, `CompatibilityFallbackHandler`, `FrameSignerFactory` and
`FrameAccountFactory`.
`--gas-estimate-multiplier 1000` is needed because forge's local estimate does not include state gas (EIP-8037): the
Safe singleton deployment uses about 18.5M gas on the devnet, and with the default the transaction runs out of gas
(and forge reports `Transaction Failure`). The addresses depend on the deployer's nonce, so deploy again after a
failed run, and `deployments/devnet.json` is written even if a broadcast fails.

`client/scripts/e2e.ts` reads `RPC_URL`, `CHAIN_ID` and `PRIVATE_KEY` from the environment or `devnet/.env`, and
the addresses from `deployments/devnet.json`. It then:

1. creates a random secp256k1 key, deploys the `FrameSigner` for it with `FrameSignerFactory`, creates a Safe with
   the signer as only owner (threshold 1) and funds it with 2 ETH;
2. sends a frame transaction from the prefunded account (the relayer) with the frames PROOF (owner over the Safe
   transaction hash), PROOF (relayer over the canonical signature hash), VERIFY (flags `0x3`) and SENDER (Safe
   `execTransaction`, 0.5 ETH to a random recipient), and checks the receipt, the Safe's `ExecutionSuccess` event,
   the Safe nonce and the balances;
3. sends the same kind of transaction without the owner's proof frame;
4. repeats the flow with a leanSPHINCS owner (`LEANSPHINCS_VERIFIER`, claim key `keccak256(pk)`): a random
   `leanSphincsSigner()` key, a second `FrameSigner` and Safe, and the same frame layout with a leanSPHINCS proof frame
   (about 5.7 kB of frame data) as owner proof over the Safe transaction hash. It checks:
   - positive: the transfer executes, nonce and balances change as above;
   - flipped signature byte: `eth_sendRawTransaction` fails with "validation prefix execution failed";
   - valid proof over a different Safe transaction hash: included, the SENDER frame reverts (`GS024`), nonce and
     balances unchanged;
   - proof frame gas limit 21299 (one below `LEANSPHINCS_PROOF_GAS_LIMIT`): `eth_sendRawTransaction` fails with
     "validation prefix execution failed", the same error as a bad signature.

   The rejection cases assert the node's error text, so a transport error does not pass.

Expected output (addresses and hashes differ per run):

```
FrameSigner 0xbd04...8B6F (key 0x2882...2980), Safe 0x8440...F387f funded with 2 ETH

[positive] frames: PROOF, PROOF, VERIFY, SENDER
[positive] tx 0x7dfb...24b7: status success, gas used 357189
[positive] frame receipts: ok/3100 gas, ok/3100 gas, ok/100 gas, ok/330809 gas
[positive] OK: Safe nonce 0 -> 1, recipient +0.5 ETH

[negative] frames: PROOF, VERIFY, SENDER
[negative] tx 0xdd69...6633: status reverted, gas used 54705
[negative] frame receipts: ok/3100 gas, ok/100 gas, reverted/30170 gas
[negative] OK: included, SENDER frame reverted (GS024), Safe nonce and balances unchanged

--- leanSPHINCS owner ---
FrameSigner 0x8C7B...dADD (key 0xd0c9...acf5), Safe 0xc1Ba...A73a

[lean positive] frames: PROOF, PROOF, VERIFY, SENDER
[lean positive] tx 0xa364...e63f: status success, gas used 704444
[lean positive] frame receipts: ok/21300 gas, ok/3100 gas, ok/100 gas, ok/330809 gas
[lean positive] OK: Safe nonce 0 -> 1, recipient +0.5 ETH

[lean bad signature] frames: PROOF, PROOF, VERIFY, SENDER
[lean bad signature] rejected by the node: EIP-8141 public mempool policy: validation prefix execution failed
[lean bad signature] OK: rejected by the node (validation prefix execution failed)

[lean wrong hash] frames: PROOF, PROOF, VERIFY, SENDER
[lean wrong hash] tx 0xb226...5b7d: status reverted, gas used 422924
[lean wrong hash] frame receipts: ok/21300 gas, ok/3100 gas, ok/100 gas, reverted/30170 gas
[lean wrong hash] OK: included, SENDER frame reverted (GS024), Safe nonce and balances unchanged

[lean low gas] frames: PROOF, PROOF, VERIFY, SENDER
[lean low gas] rejected by the node: EIP-8141 public mempool policy: validation prefix execution failed
[lean low gas] OK: rejected by the node
```

The leanSPHINCS transfer uses about twice the gas of the secp256k1 one (704444 against 357201), although its frames
use only 18200 more. Most of the difference is the intrinsic cost of the 5.7 kB proof frame data.

Without the owner's proof frame the node still accepts and includes the transaction (the relayer's own frames are
valid and it pays for the gas). `HASCLAIM` returns 0 in the SENDER frame, the `FrameSigner` answers `0xffffffff`,
and the Safe reverts with `GS024`, so the receipt status is `0x0` with the last frame reverted. This can be checked
with `debug_traceTransaction` (`callTracer`), which reth supports.

Notes:

- Gas: deployments and `execTransaction` need generous limits because the devnet charges state gas separately
  (EIP-8037). The script sets 30M for the contract transactions and `gasLimit` 500k / `stateGasLimit` 1M for the
  SENDER frame. Unused gas is not charged.
- The node's public mempool policy rejected a frame transaction with `maxFeePerGas` 1 gwei and
  `maxPriorityFeePerGas` 1 million wei (`validation prefix execution failed`, nothing else wrong in the frames). It
  accepts 10 gwei and 1 gwei, which the script uses. The exact rule (probably a minimum priority fee) was not checked.
- Shortly after the devnet starts, the same error (`validation prefix execution failed`) can also reject valid frame
  transactions with a SENDER frame. Sending the same transaction again a little later succeeds. The cause is unknown.
- A proof frame is charged its full execution gas limit. The client sets it to exactly what a `SECP256K1_VERIFIER`
  proof frame needs, 3100 (see [frame-transactions.md](frame-transactions.md#protocol-verifiers)).

## FrameAccount end to end

`npm run e2e:account` (in `client/`, same prerequisites and deployment as above) runs `FrameAccount` senders: a smart
account bound to one `(verifier, key)` that is deployed with `FrameAccountFactory` and sends its own frame
transactions. `client/scripts/frameAccount.ts`, for a secp256k1 key and for a leanSPHINCS key:

1. predicts the account address (factory `predict`, checked against `frameAccountAddress` and the generated creation
   code), funds it with 2 ETH from the relayer and deploys it with a regular relayer transaction (the address is
   funded first, and a front-run deployment is harmless: same code, same address, `deploy` is idempotent). It checks
   code, `verifier()`, `key()` and the nonce (1 after `CREATE2`);
2. sends PROOF (account key over the canonical signature hash), VERIFY (`frameAccountVerifyFrame`, target `null`) and
   SENDER (0.5 ETH to a fresh address) with sender = account, twice (nonce 1, then 2), and checks receipt, frame
   receipts, balances and nonce. Positive sends are retried up to 5 times after 10 s if the node answers
   `validation prefix execution failed` (see the note on the first minutes after the start above);
3. asserts the node's error for: no proof frame, a proof by another key of the same verifier, a proof over a
   non-zero `msg`, VERIFY with flags 0 (`unrecognized validation prefix`) and a VERIFY gas limit one below the minimum;
4. for the secp256k1 key, sends the same transfer from the key as a plain EOA with default code, for comparison;
5. informational: tries the deployment in the account's first frame transaction (DEFAULT deploy frame before VERIFY).

Expected output (addresses and hashes differ per run):

```
--- secp256k1 account ---
FrameAccount 0x694ad7cC203d8c003bd1F1F87bfcB41edeCC63fd (key 0x0000...3c9a) deployed by the relayer, funded with 2 ETH, nonce 1

[secp256k1 positive] frames: PROOF, VERIFY, SENDER, nonce 1
[secp256k1 positive] tx 0x89a8...09e7: status success, gas used 211022
[secp256k1 positive] frame receipts: ok/3100 gas, ok/361 gas, ok/186600 gas
[secp256k1 positive] OK: recipient +0.5 ETH, sender -0.50000001 ETH, nonce 1 -> 2

[secp256k1 second] frames: PROOF, VERIFY, SENDER, nonce 2
[secp256k1 second] tx 0x8059...fb67: status success, gas used 211022
[secp256k1 second] frame receipts: ok/3100 gas, ok/361 gas, ok/186600 gas
[secp256k1 second] OK: recipient +0.5 ETH, sender -0.50000001 ETH, nonce 2 -> 3
[secp256k1] VERIFY frame charged 361 gas (limit 361)

[secp256k1 no proof] frames: VERIFY, SENDER
[secp256k1 no proof] rejected by the node: EIP-8141 public mempool policy: validation prefix execution failed

[secp256k1 other key] frames: PROOF, VERIFY, SENDER
[secp256k1 other key] rejected by the node: EIP-8141 public mempool policy: validation prefix execution failed

[secp256k1 non-canonical msg] frames: PROOF, VERIFY, SENDER
[secp256k1 non-canonical msg] rejected by the node: EIP-8141 public mempool policy: validation prefix execution failed

[secp256k1 VERIFY flags 0] frames: PROOF, VERIFY, SENDER
[secp256k1 VERIFY flags 0] rejected by the node: EIP-8141 public mempool policy: unrecognized validation prefix

[secp256k1 VERIFY gas limit 360] frames: PROOF, VERIFY, SENDER
[secp256k1 VERIFY gas limit 360] rejected by the node: EIP-8141 public mempool policy: validation prefix execution failed

--- leanSPHINCS account ---
FrameAccount 0xB8aCbf092E86f00105a1DdE84D6f5FBe08839E79 (key 0x9ceb...7437) deployed by the relayer, funded with 2 ETH, nonce 1

[leanSPHINCS positive] frames: PROOF, VERIFY, SENDER, nonce 1
[leanSPHINCS positive] tx 0x3564...b6db: status success, gas used 568976
[leanSPHINCS positive] frame receipts: ok/21300 gas, ok/361 gas, ok/186600 gas
[leanSPHINCS positive] OK: recipient +0.5 ETH, sender -0.50000001 ETH, nonce 1 -> 2

[leanSPHINCS second] frames: PROOF, VERIFY, SENDER, nonce 2
[leanSPHINCS second] tx 0xb6a3...2669: status success, gas used 568976
[leanSPHINCS second] frame receipts: ok/21300 gas, ok/361 gas, ok/186600 gas
[leanSPHINCS second] OK: recipient +0.5 ETH, sender -0.50000001 ETH, nonce 2 -> 3
[leanSPHINCS] VERIFY frame charged 361 gas (limit 361)

[leanSPHINCS no proof] frames: VERIFY, SENDER
[leanSPHINCS no proof] rejected by the node: EIP-8141 public mempool policy: validation prefix execution failed

[leanSPHINCS other key] frames: PROOF, VERIFY, SENDER
[leanSPHINCS other key] rejected by the node: EIP-8141 public mempool policy: validation prefix execution failed

[leanSPHINCS non-canonical msg] frames: PROOF, VERIFY, SENDER
[leanSPHINCS non-canonical msg] rejected by the node: EIP-8141 public mempool policy: validation prefix execution failed

[leanSPHINCS VERIFY flags 0] frames: PROOF, VERIFY, SENDER
[leanSPHINCS VERIFY flags 0] rejected by the node: EIP-8141 public mempool policy: unrecognized validation prefix

[leanSPHINCS VERIFY gas limit 360] frames: PROOF, VERIFY, SENDER
[leanSPHINCS VERIFY gas limit 360] rejected by the node: EIP-8141 public mempool policy: validation prefix execution failed

--- EOA 0x0a502C210C288d412d2dB56c1EfF26a310BC3C9a (default code) ---

[EOA positive] frames: PROOF, VERIFY, SENDER, nonce 0
[EOA positive] tx 0xbc07...018a: status success, gas used 210761
[EOA positive] frame receipts: ok/3100 gas, ok/100 gas, ok/186600 gas
[EOA positive] OK: recipient +0.5 ETH, sender -0.50000001 ETH, nonce 0 -> 1
[EOA] VERIFY frame charged 100 gas, SENDER frame 186600 gas

--- informational: deploy frame in the first transaction ---
[deploy frame] frames: PROOF, DEFAULT, VERIFY, SENDER, nonce 0
[deploy frame] not accepted (informational): EIP-8141 public mempool policy: verification gas budget exceeded
```

Gas measured on the devnet: the VERIFY frame of a `FrameAccount` is charged what it uses, 361 gas (an EOA's default
code: 100), so `FRAME_ACCOUNT_VERIFY_GAS_LIMIT` is 361: 360 is rejected, 361 accepted. Unlike a proof frame, a VERIFY
frame is not charged its limit. A transfer costs 211022 gas from a secp256k1 account (210761 from the EOA) and 568976
from a leanSPHINCS account; the SENDER frame costs 186600 in all three.

Deployment in the first transaction is not accepted by the node: `verification gas budget exceeded`. The deploy
frame is part of the validation prefix (the frames up to the one that sets the payer), which the public mempool limits
to `MAX_VERIFY_GAS` = 100000. So the main path deploys with a regular transaction. Follow-up: deploy in the first
frame transaction (self-paying) if the mempool rules allow it later. The deploy frame's gas was not measured, so
`DEPLOY_FRAME_ACCOUNT_GAS_LIMIT` and its state gas limit stay estimates.

## Configuration

`devnet/network_params.yaml` is the ethereum-package args file. The settings that change often are variables at
the top of `devnet/lib.sh`, and can be overridden from the environment (`start.sh` writes them into a temporary
copy of the params file):

```sh
DORA=1 devnet/start.sh                                    # also start the dora block explorer
EL_TYPE=besu devnet/start.sh                              # another execution client
EL_IMAGE=ethpandaops/reth:hegota-devnet-1 devnet/start.sh
```

Variables: `PACKAGE`, `PACKAGE_REF`, `ENCLAVE`, `EL_TYPE` (`reth`; `ethpandaops/<client>:hegota-devnet-0` also
exists for `nethermind`, `besu`, `erigon` and `ethrex`), `EL_IMAGE`, `CL_TYPE`, `CL_IMAGE`, `GLOAS_FORK_EPOCH`,
`HEZE_FORK_EPOCH`, `EIP8483_FORK_EPOCH`, `SECONDS_PER_SLOT`, `GENESIS_GENERATOR_IMAGE` (6.2.12; empty = package
default), `PRELOADED_CONTRACTS` (`devnet/preloaded-contracts.json`; empty = none),
`WAIT_TIMEOUT`, `EL_SERVICE` and `PRIVATE_KEY`.

### Updating the devnet tags

The `hegota-devnet-0` tags may be replaced or removed. For a new devnet, read its spec on
[notes.ethereum.org/@ethpandaops](https://notes.ethereum.org/@ethpandaops), then change the images and fork epochs in
`devnet/lib.sh` and `devnet/network_params.yaml` (keep both in sync). If the package no longer starts, pick a newer
`PACKAGE_REF` (commit or tag of the ethereum-package). The pinned commit is
`77cbfbb3f2c6ea7642ef612b087f18673a956d68` (main on 2026-12-04).

## Known issues

Tested on 2026-12-10 with ethereum-package `77cbfbb`, Kurtosis 1.23.0, genesis generator 6.2.12 and the
`hegota-devnet-0` images (reth passes the fork and includes frame transactions):

- **Genesis patch for EIP-8483.** The `hegota-devnet-0` clients (Nethermind `v2.4.0-preview+97e06201`, reth
  `hegota-devnet-0` of 2026-12-10) expect the EIP-8483 validator PQ registration contract at
  `0x00001d5A7FefeD30F9D0C889bC8C7936b6a96258`. Genesis generator 6.2.12 puts it at
  `0x0000A087e18201ADFAb5f03b33Cb571F7E158344` (the builder contract `0x00001d22…ee20` matches). Without the
  contract the chain stalls at the fork (`PQ registration contract ... has no code` in reth,
  `PqValidatorRegistrationsEmpty: Contract is not deployed` in Nethermind). `devnet/preloaded-contracts.json` adds
  the generator's validator contract (code and storage from its `system-contracts.yaml`) at the client address, and
  `start.sh` passes it as `additional_preloaded_contracts`. This only affects the CL-facing PQ registration requests,
  not frame transactions. Once client and generator agree, set `PRELOADED_CONTRACTS=` (empty) and remove the file.
- **Nethermind still stalls at the fork** with the patch (`PqValidatorRegistrationsEmpty`): it expects the
  validator contract at yet another address, which is not visible in its binaries. That is why `EL_TYPE` defaults to
  reth. besu, erigon and ethrex are untested.
- A single Teku node waits for peers forever, so `network_params.yaml` sets `--Xstartup-target-peer-count=0` (Teku
  only). With another `CL_TYPE`, remove `cl_extra_params`.
- The genesis only contains the EIP-8483 predeploys if `eip8483_fork_epoch` is scheduled (package commit
  `247ce059`), so it is set to 1.
- The package enables `frames_enabled` automatically when an image name contains `frame` or `bogota`. The
  `hegota-devnet-0` tags contain neither, so the CL keeps the Heze fork.
- The wait for the fork assumes one block per slot and the mainnet preset (32 slots per epoch).

### Podman

Kurtosis needs a Docker API. With Podman 4.9.3 (rootful, `DOCKER_HOST=unix:///run/podman/podman.sock`), the Kurtosis
engine only starts after Podman's default network is renamed to `bridge` (`[network] default_network = "bridge"` in
`containers.conf`, then restart `podman system service`), and creating the enclave still fails with `An error
occurred while getting the reverse proxy enclave network IP address ... This is a bug in Kurtosis`. Use Docker.
Podman 5.x was not tested.

## Troubleshooting

- `Cannot connect to the Docker daemon`: start Docker.
- `enclave ... already exists`: run `devnet/stop.sh`.
- Fork not reached within `WAIT_TIMEOUT` (900 s): see Known issues, then the EL and CL logs
  (`kurtosis service logs safe-frame-devnet cl-1-teku-reth`).
- Image pull errors: the tag no longer exists, see "Updating the devnet tags".
- Docker Hub `429` rate limit: pre-pull the images, or pull `mirror.gcr.io/<image>` and `docker tag` it as `<image>`.
- **Kurtosis cannot clone from GitHub** (`Error in cloning git repository`, for example behind an HTTPS proxy): run
  `devnet/vendor-package.sh` to clone the package and its dependencies into `devnet/.vendor` and map them with
  `replace:` entries, then `PACKAGE=devnet/.vendor/ethereum-package devnet/start.sh`.
- Reset everything: `devnet/stop.sh && kurtosis clean -a`.
