#!/usr/bin/env bash
# Fails if a test harness differs from its production Yul object outside the marked block.
# Each entry of OBJECTS is "<production file> <harness file> <marker>"; the block is delimited by
# "// BEGIN <marker>" and "// END <marker>".
set -euo pipefail

cd "$(dirname "$0")/.."

OBJECTS=(
    "src/FrameSigner.yul test/yul/FrameSignerHarness.yul hasClaim"
    "src/FrameAccount.yul test/yul/FrameAccountHarness.yul frame opcodes"
)

for entry in "${OBJECTS[@]}"; do
    read -r production harness marker <<<"$entry"

    strip() {
        sed -e "/\/\/ BEGIN $marker/,/\/\/ END $marker/d" "$1"
    }

    for file in "$production" "$harness"; do
        for tag in "// BEGIN $marker" "// END $marker"; do
            if [ "$(grep -cF -- "$tag" "$file")" -ne 1 ]; then
                echo "error: $file must contain exactly one '$tag'" >&2
                exit 1
            fi
        done
    done

    if ! diff -u <(strip "$production") <(strip "$harness"); then
        echo "error: harness differs from $(basename "$production") outside the $marker block" >&2
        exit 1
    fi
    echo "harness matches $(basename "$production") outside the $marker block"
done
