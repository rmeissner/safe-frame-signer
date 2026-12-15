// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.30;

/// @notice Minimal EIP-8141 smart account bound to one claim key `(verifier, key)`, a drop-in replacement for an EOA.
/// @dev In a `VERIFY` frame the entry point calls the account with empty calldata, and the account approves the frame's
/// allowed scope if the transaction proves `(verifier, key, TXPARAM(SIG_HASH))`, otherwise it reverts. Every other
/// call (including plain ETH transfers) succeeds and does nothing. There is no other function: the account acts
/// through `SENDER` frames.
interface IFrameAccount {
    /// @notice The protocol verifier address of the claim.
    function verifier() external view returns (address);

    /// @notice The key of the claim, for example a signer address or a public key.
    function key() external view returns (bytes32);
}
