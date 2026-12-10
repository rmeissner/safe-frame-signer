#!/usr/bin/env bash
# Removes the devnet enclave and devnet/.env.
set -euo pipefail
# shellcheck source=devnet/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

require kurtosis "Install Kurtosis: https://docs.kurtosis.com/install/"
kurtosis enclave rm -f "$ENCLAVE"
rm -f "$ENV_FILE"
