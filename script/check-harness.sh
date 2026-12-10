#!/usr/bin/env bash
# Fails if the test harness differs from the production Yul object outside the hasClaim block.
set -euo pipefail

cd "$(dirname "$0")/.."

strip() {
    sed -e '/\/\/ BEGIN hasClaim/,/\/\/ END hasClaim/d' "$1"
}

for file in src/FrameSigner.yul test/yul/FrameSignerHarness.yul; do
    for marker in "// BEGIN hasClaim" "// END hasClaim"; do
        if [ "$(grep -cF -- "$marker" "$file")" -ne 1 ]; then
            echo "error: $file must contain exactly one '$marker'" >&2
            exit 1
        fi
    done
done

if ! diff -u <(strip src/FrameSigner.yul) <(strip test/yul/FrameSignerHarness.yul); then
    echo "error: harness differs from FrameSigner.yul outside the hasClaim block" >&2
    exit 1
fi
echo "harness matches FrameSigner.yul outside the hasClaim block"
