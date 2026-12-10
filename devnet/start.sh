#!/usr/bin/env bash
# Starts the local frame transaction devnet and writes devnet/.env. See docs/devnet.md.
set -euo pipefail
# shellcheck source=devnet/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require docker "Install Docker: https://docs.docker.com/engine/install/"
require kurtosis "Install Kurtosis: https://docs.kurtosis.com/install/"
require curl "Install curl."
require jq "Install jq."
docker info >/dev/null 2>&1 || {
  echo "error: the Docker daemon is not running or not reachable." >&2
  exit 1
}

if kurtosis enclave inspect "$ENCLAVE" >/dev/null 2>&1; then
  echo "error: enclave '$ENCLAVE' already exists. Run devnet/stop.sh first." >&2
  exit 1
fi

# Apply the overrides on top of network_params.yaml.
services="[]"
if [ "$DORA" = "1" ]; then services="[dora]"; fi
args="$(mktemp)"
trap 'rm -f "$args"' EXIT
sed -E \
  -e "s#(el_type:).*#\1 $EL_TYPE#" \
  -e "s#(el_image:).*#\1 $EL_IMAGE#" \
  -e "s#(cl_type:).*#\1 $CL_TYPE#" \
  -e "s#(cl_image:).*#\1 $CL_IMAGE#" \
  -e "s#(seconds_per_slot:).*#\1 $SECONDS_PER_SLOT#" \
  -e "s#(gloas_fork_epoch:).*#\1 $GLOAS_FORK_EPOCH#" \
  -e "s#(heze_fork_epoch:).*#\1 $HEZE_FORK_EPOCH#" \
  -e "s#(eip8483_fork_epoch:).*#\1 $EIP8483_FORK_EPOCH#" \
  -e "s#^(additional_services:).*#\1 $services#" \
  "$DEVNET_DIR/network_params.yaml" >"$args"
if [ -n "$PRELOADED_CONTRACTS" ]; then
  contracts="$(jq -c . "$PRELOADED_CONTRACTS")"
  tmp="$(mktemp)"
  awk -v line="  additional_preloaded_contracts: '$contracts'" '{ print } /^network_params:/ { print line }' "$args" >"$tmp"
  mv "$tmp" "$args"
fi
if [ -n "$GENESIS_GENERATOR_IMAGE" ] && ! grep -q '^ethereum_genesis_generator_params:' "$args"; then
  printf 'ethereum_genesis_generator_params:\n  image: %s\n' "$GENESIS_GENERATOR_IMAGE" >>"$args"
fi

if [ -d "$PACKAGE" ]; then
  package_ref="$PACKAGE" # local checkout, no @ref
else
  package_ref="$PACKAGE@$PACKAGE_REF"
fi
echo "Starting enclave '$ENCLAVE' ($package_ref)..."
kurtosis run --enclave "$ENCLAVE" "$package_ref" --args-file "$args"

RPC_URL="$(rpc_url)"
deadline=$((SECONDS + WAIT_TIMEOUT))

echo "Waiting for the RPC at $RPC_URL..."
until chain_id_hex="$(rpc eth_chainId | jq -er .result)"; do
  [ "$SECONDS" -lt "$deadline" ] || {
    echo "error: the RPC did not respond within ${WAIT_TIMEOUT}s." >&2
    exit 1
  }
  sleep 2
done
chain_id=$((chain_id_hex))

# The chain makes one block per slot, so the block number follows the slot number.
fork_block=$((HEZE_FORK_EPOCH * SLOTS_PER_EPOCH))
echo "Waiting for the Heze/Bogota fork (epoch $HEZE_FORK_EPOCH, slot $fork_block)..."
until [ "$(($(rpc eth_blockNumber | jq -er .result)))" -ge "$fork_block" ] 2>/dev/null; do
  [ "$SECONDS" -lt "$deadline" ] || {
    echo "error: the fork was not reached within ${WAIT_TIMEOUT}s." >&2
    echo "See docs/devnet.md, 'Known issues'. EL logs: kurtosis service logs $ENCLAVE $EL_SERVICE" >&2
    exit 1
  }
  sleep 3
done

cat >"$ENV_FILE" <<ENV
RPC_URL=$RPC_URL
CHAIN_ID=$chain_id
PRIVATE_KEY=$PRIVATE_KEY
ENV
echo "Devnet is past the fork. Wrote $ENV_FILE (chain id $chain_id)."
