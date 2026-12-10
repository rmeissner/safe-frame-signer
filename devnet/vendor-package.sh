#!/usr/bin/env bash
# Clones the ethereum-package at PACKAGE_REF and its Kurtosis dependencies into devnet/.vendor, for networks where
# the Kurtosis engine cannot reach GitHub. Then run: PACKAGE=devnet/.vendor/ethereum-package devnet/start.sh
set -euo pipefail
# shellcheck source=devnet/lib.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

dir="$DEVNET_DIR/.vendor"
mkdir -p "$dir"
clone() { [ -d "$dir/$2" ] || git clone -q "https://github.com/$1/$2" "$dir/$2"; }
clone ethpandaops ethereum-package
git -C "$dir/ethereum-package" checkout -q "$PACKAGE_REF"
for p in redis-package postgres-package prometheus-package; do clone kurtosis-tech "$p"; done
clone bharath-123 db-adminer-package
# Map the GitHub dependencies, transitive ones included, to the local clones. Only the root package's
# replace entries apply.
grep -q '^replace:' "$dir/ethereum-package/kurtosis.yml" ||
  printf 'replace:\n  github.com/kurtosis-tech/redis-package: ../redis-package\n  github.com/kurtosis-tech/postgres-package: ../postgres-package\n  github.com/kurtosis-tech/prometheus-package: ../prometheus-package\n  github.com/bharath-123/db-adminer-package: ../db-adminer-package\n' >>"$dir/ethereum-package/kurtosis.yml"
echo "Vendored into $dir. Run: PACKAGE=$dir/ethereum-package devnet/start.sh"
