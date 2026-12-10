#!/usr/bin/env bash
# Prints the devnet endpoints and the current head.
set -euo pipefail
# shellcheck source=devnet/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require kurtosis "Install Kurtosis: https://docs.kurtosis.com/install/"
require curl "Install curl."
require jq "Install jq."
kurtosis enclave inspect "$ENCLAVE" >/dev/null 2>&1 || {
  echo "Enclave '$ENCLAVE' is not running. Start it with devnet/start.sh." >&2
  exit 1
}
RPC_URL="$(rpc_url)"
echo "Enclave:  $ENCLAVE"
echo "RPC URL:  $RPC_URL"
echo "Chain ID: $(($(rpc eth_chainId | jq -er .result)))"
echo "Head:     $(($(rpc eth_blockNumber | jq -er .result)))"
echo "Fork at:  block $((HEZE_FORK_EPOCH * SLOTS_PER_EPOCH)) (Heze/Bogota)"
echo "Dora:     $(kurtosis port print "$ENCLAVE" dora http 2>/dev/null || echo 'not running')"
if [ -f "$ENV_FILE" ]; then echo "Env file: $ENV_FILE"; fi
