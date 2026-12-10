// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.30;

/// @notice EIP-8141 constants. The addresses and the opcode are provisional (see docs/frame-transactions.md).
library FrameConstants {
    address internal constant SECP256K1_VERIFIER = address(0x81a1);
    address internal constant P256_VERIFIER = address(0x81a2);
    address internal constant LEANSPHINCS_VERIFIER = address(0x81a3);

    /// @dev The `HASCLAIM` instruction.
    uint8 internal constant HASCLAIM_OPCODE = 0xb4;

    /// @dev `bytes4(keccak256("isValidSignature(bytes32,bytes)"))`
    bytes4 internal constant ERC1271_MAGIC_VALUE = 0x1626ba7e;
    /// @dev `bytes4(keccak256("isValidSignature(bytes,bytes)"))`, used by Safe 1.3.0 and 1.4.1.
    bytes4 internal constant LEGACY_ERC1271_MAGIC_VALUE = 0x20c13b0b;
    bytes4 internal constant ERC1271_INVALID_VALUE = 0xffffffff;
}
