// SPDX-License-Identifier: Apache-2.0
// ERC-1271 signer that accepts a hash if the frame transaction proves the claim (verifier, key, hash).
// Constructor input, appended to the creation code: abi.encode(address verifier, bytes32 key).
// test/yul/FrameSignerHarness.yul must stay identical except for the hasClaim block (script/check-harness.sh).
object "FrameSigner" {
    code {
        // Constructor input is exactly two words, appended to the creation code.
        if iszero(eq(codesize(), add(datasize("FrameSigner"), 64))) { revert(0, 0) }
        if callvalue() { revert(0, 0) }
        codecopy(0, datasize("FrameSigner"), 64)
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
            if callvalue() { revert(0, 0) }
            if lt(calldatasize(), 4) { revert(0, 0) }

            switch shr(224, calldataload(0))
            // isValidSignature(bytes32 hash, bytes signature), ERC-1271 and Safe >= 1.5.0.
            // Safe calls abi.encodeWithSelector(selector, dataHash, contractSignature) where contractSignature is
            // empty for our signature encoding (checkContractSignature in Safe.sol), so the only accepted calldata is
            // the canonical encoding with an empty signature: selector, hash, offset 0x40, length 0 (100 bytes).
            case 0x1626ba7e {
                if lt(calldatasize(), 100) { revert(0, 0) }
                let valid := 0
                if and(
                    and(eq(calldatasize(), 100), eq(calldataload(36), 0x40)),
                    iszero(calldataload(68))
                ) { valid := checkClaim(calldataload(4)) }
                returnBytes4(0x1626ba7e, valid)
            }
            // isValidSignature(bytes data, bytes signature), legacy ERC-1271 and Safe 1.3.0 and 1.4.1.
            // These Safes pass data = txHashData = 0x1901 || domainSeparator || safeTxStructHash and the claim is
            // over keccak256(data), the safeTxHash. Accepted calldata is the canonical encoding with an empty
            // signature: selector, 0x40, offset of signature, len(data), data padded to 32 bytes, 0 (signature length).
            case 0x20c13b0b {
                if lt(calldatasize(), 100) { revert(0, 0) }
                let valid := 0
                let len := calldataload(68)
                // len <= calldatasize() also rules out overflows below.
                if and(eq(calldataload(4), 0x40), iszero(gt(len, calldatasize()))) {
                    let sigOffset := add(96, and(add(len, 31), not(31)))
                    if and(
                        and(eq(calldataload(36), sigOffset), eq(calldatasize(), add(sigOffset, 36))),
                        iszero(calldataload(add(sigOffset, 4)))
                    ) {
                        calldatacopy(0, 100, len)
                        valid := checkClaim(keccak256(0, len))
                    }
                }
                returnBytes4(0x20c13b0b, valid)
            }
            // verifier()
            case 0x2b7ac3f3 {
                mstore(0, loadimmutable("verifier"))
                return(0, 32)
            }
            // key()
            case 0x3943380c {
                mstore(0, loadimmutable("key"))
                return(0, 32)
            }
            default { revert(0, 0) }

            function checkClaim(hash) -> valid {
                valid := hasClaim(loadimmutable("verifier"), loadimmutable("key"), hash)
            }

            // Returns the ABI-encoded bytes4 magic value if valid is 1, and 0xffffffff otherwise.
            function returnBytes4(magic, valid) {
                switch valid
                case 1 { mstore(0, shl(224, magic)) }
                default { mstore(0, shl(224, 0xffffffff)) }
                return(0, 32)
            }

            // BEGIN hasClaim
            // Test double: asks MockClaims (etched at a fixed address) instead of executing HASCLAIM.
            function hasClaim(verifier, key, msg) -> found {
                mstore(0, verifier)
                mstore(32, key)
                mstore(64, msg)
                if iszero(staticcall(gas(), 0xc1a1c1a1c1a1c1a1c1a1c1a1c1a1c1a1c1a1c1a1, 0, 96, 0, 32)) { revert(0, 0) }
                found := mload(0)
            }
            // END hasClaim
        }
    }
}
