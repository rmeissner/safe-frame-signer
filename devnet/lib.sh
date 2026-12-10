#!/usr/bin/env bash
# Shared settings for the devnet scripts. Every value can be overridden from the environment.
# shellcheck disable=SC2034  # variables are used by the scripts that source this file

DEVNET_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ethpandaops/ethereum-package commit (main on 2026-12-04, after v6.1.0). It has the gloas_fork_epoch and
# heze_fork_epoch network_params. To update: pick a newer commit or tag.
PACKAGE_REF="${PACKAGE_REF:-77cbfbb3f2c6ea7642ef612b087f18673a956d68}"
# PACKAGE may also be a local directory (see docs/devnet.md, "Kurtosis cannot clone from GitHub").
PACKAGE="${PACKAGE:-github.com/ethpandaops/ethereum-package}"
ENCLAVE="${ENCLAVE:-safe-frame-devnet}"
# Image tags (hegota-devnet-0 may be replaced by a later devnet tag).
EL_TYPE="${EL_TYPE:-reth}" # also published: nethermind, besu, erigon, ethrex (not geth); see docs/devnet.md
EL_IMAGE="${EL_IMAGE:-ethpandaops/$EL_TYPE:hegota-devnet-0}"
CL_TYPE="${CL_TYPE:-teku}" # ethpandaops/lighthouse:hegota-devnet-0 does not exist
CL_IMAGE="${CL_IMAGE:-ethpandaops/teku:hegota-devnet-0}"
GLOAS_FORK_EPOCH="${GLOAS_FORK_EPOCH:-0}"
HEZE_FORK_EPOCH="${HEZE_FORK_EPOCH:-1}"
EIP8483_FORK_EPOCH="${EIP8483_FORK_EPOCH:-1}"
GENESIS_GENERATOR_IMAGE="${GENESIS_GENERATOR_IMAGE-ethpandaops/ethereum-genesis-generator:6.2.12}" # empty = package default
# Contracts added to the genesis alloc (JSON object: address -> {balance, nonce, code, storage}). Empty = none.
# See docs/devnet.md, "Genesis patch".
PRELOADED_CONTRACTS="${PRELOADED_CONTRACTS-$DEVNET_DIR/preloaded-contracts.json}"
SECONDS_PER_SLOT="${SECONDS_PER_SLOT:-6}"
SLOTS_PER_EPOCH="${SLOTS_PER_EPOCH:-32}" # mainnet preset
DORA="${DORA:-0}"                        # 1 adds the dora block explorer
WAIT_TIMEOUT="${WAIT_TIMEOUT:-900}"      # seconds to wait for the RPC and for the fork
EL_SERVICE="${EL_SERVICE:-el-1-${EL_TYPE}-${CL_TYPE}}"
# First prefunded account of the package (m/44'/60'/0'/0/0 of its default mnemonic), see
# src/prelaunch_data_generator/genesis_constants/genesis_constants.star in the package.
# Public test key, never use it on a real network.
PRIVATE_KEY="${PRIVATE_KEY:-0xbcdf20249abf0ed6d944c0288fad489e33f66b3960d9e6229c1cd214ed3bbe31}"
ENV_FILE="${ENV_FILE:-$DEVNET_DIR/.env}"

require() {
  command -v "$1" >/dev/null 2>&1 || {
    echo "error: '$1' not found. $2" >&2
    exit 1
  }
}

# Prints the host RPC URL of the execution client.
rpc_url() {
  local addr
  addr="$(kurtosis port print "$ENCLAVE" "$EL_SERVICE" rpc)" || return 1
  echo "http://${addr#http://}"
}

# Calls a JSON-RPC method without parameters on $RPC_URL and prints the response.
rpc() {
  curl -sf -m 5 -H 'Content-Type: application/json' \
    --data "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$1\",\"params\":[]}" "$RPC_URL"
}
