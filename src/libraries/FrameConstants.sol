// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.30;

/// @notice EIP-8141 constants. The addresses and the opcode are provisional (see docs/frame-transactions.md).
library FrameConstants {
    address internal constant SECP256K1_VERIFIER = address(0x81a1);
    address internal constant P256_VERIFIER = address(0x81a2);
    address internal constant LEANSPHINCS_VERIFIER = address(0x81a3);

    /// @dev The `HASCLAIM` instruction.
    uint8 internal constant HASCLAIM_OPCODE = 0xb4;
    /// @dev The `TXPARAM` instruction.
    uint8 internal constant TXPARAM_OPCODE = 0xb0;
    /// @dev The `FRAMEPARAM` instruction.
    uint8 internal constant FRAMEPARAM_OPCODE = 0xb3;
    /// @dev The `APPROVE` instruction.
    uint8 internal constant APPROVE_OPCODE = 0xaa;

    /// @dev The caller of every frame of a frame transaction.
    address internal constant ENTRY_POINT = address(0xaa);

    /// @dev `TXPARAM` index of the canonical signature hash.
    uint256 internal constant TXPARAM_SIG_HASH = 0x08;
    /// @dev `TXPARAM` index of the index of the currently executing frame.
    uint256 internal constant TXPARAM_FRAME_INDEX = 0x0a;
    /// @dev `FRAMEPARAM` index of the mode of a frame.
    uint256 internal constant FRAMEPARAM_MODE = 0x02;
    /// @dev `FRAMEPARAM` index of the allowed scope of a frame (`flags & 0x3`).
    uint256 internal constant FRAMEPARAM_ALLOWED_SCOPE = 0x06;
    /// @dev Frame mode `VERIFY`.
    uint256 internal constant FRAME_MODE_VERIFY = 1;

    /// @dev `bytes4(keccak256("isValidSignature(bytes32,bytes)"))`
    bytes4 internal constant ERC1271_MAGIC_VALUE = 0x1626ba7e;
    /// @dev `bytes4(keccak256("isValidSignature(bytes,bytes)"))`, used by Safe 1.3.0 and 1.4.1.
    bytes4 internal constant LEGACY_ERC1271_MAGIC_VALUE = 0x20c13b0b;
    bytes4 internal constant ERC1271_INVALID_VALUE = 0xffffffff;
}
