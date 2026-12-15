// SPDX-License-Identifier: Apache-2.0
// Minimal EIP-8141 smart account bound to one claim key (verifier, key). In a VERIFY frame it approves the
// transaction if the claim (verifier, key, signature hash) is proven; every other call succeeds and does nothing.
// Constructor input, appended to the creation code: abi.encode(address verifier, bytes32 key).
// test/yul/FrameAccountHarness.yul must stay identical except for the frame opcodes block (script/check-harness.sh).
object "FrameAccount" {
    code {
        // Constructor input is exactly two words, appended to the creation code.
        if iszero(eq(codesize(), add(datasize("FrameAccount"), 64))) { revert(0, 0) }
        if callvalue() { revert(0, 0) }
        codecopy(0, datasize("FrameAccount"), 64)
        let verifier := mload(0)
        let key := mload(32)
        // The verifier is an address and the key is not zero.
        if shr(160, verifier) { revert(0, 0) }
        if iszero(key) { revert(0, 0) }

        // Copy the runtime code to memory, fill in the immutables and return it.
        datacopy(0, dataoffset("runtime"), datasize("runtime"))
        setimmutable(0, "verifier", verifier)
        setimmutable(0, "key", key)
        return(0, datasize("runtime"))
    }

    object "runtime" {
        code {
            // verifier() and key() answer any caller. The calldata must be exactly the selector.
            if eq(calldatasize(), 4) {
                switch shr(224, calldataload(0))
                case 0x2b7ac3f3 {
                    mstore(0, loadimmutable("verifier"))
                    return(0, 32)
                }
                case 0x3943380c {
                    mstore(0, loadimmutable("key"))
                    return(0, 32)
                }
            }

            // Frame opcodes halt outside a frame transaction, so they only run for the entry point, which is
            // the caller of every frame of a frame transaction (0xaa).
            if eq(caller(), 0xaa) {
                // MODE of the current frame is VERIFY (1).
                if eq(frameParam(txParam(0x0a), 0x02), 1) {
                    // As the default code of an EOA: no calldata, and a non-zero allowed scope.
                    if calldatasize() { revert(0, 0) }
                    let scope := frameParam(txParam(0x0a), 0x06)
                    if iszero(scope) { revert(0, 0) }
                    // The key must have signed the canonical signature hash (TXPARAM 0x08).
                    if iszero(eq(hasClaim(loadimmutable("verifier"), loadimmutable("key"), txParam(0x08)), 1)) {
                        revert(0, 0)
                    }
                    approve(0, 0, scope)
                }
            }
            // Any other call succeeds with no return data, like an EOA, and accepts ETH.
            stop()

            // BEGIN frame opcodes
            // The first verbatim argument is the top of the stack at the instruction (see
            // docs/frame-transactions.md). Opcodes follow the EIP-8141 draft.
            // TXPARAM (0xb0): param -> value.
            function txParam(param) -> value {
                value := verbatim_1i_1o(hex"b0", param)
            }
            // FRAMEPARAM (0xb3): frame index on top, then param -> value.
            function frameParam(index, param) -> value {
                value := verbatim_2i_1o(hex"b3", index, param)
            }
            // HASCLAIM (0xb4): verifier on top, then key, then msg -> 1 if proven.
            function hasClaim(verifier, key, msg) -> found {
                found := verbatim_3i_1o(hex"b4", verifier, key, msg)
            }
            // APPROVE (0xaa): offset on top, then length, then scope. Exits the frame like RETURN.
            function approve(offset, length, scope) {
                verbatim_3i_0o(hex"aa", offset, length, scope)
            }
            // END frame opcodes
        }
    }
}
