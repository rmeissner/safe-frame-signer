// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.30;

/// @notice ERC-1271 signer bound to one claim key `(verifier, key)` that is proven in a frame transaction.
interface IFrameSigner {
    /// @notice The protocol verifier address of the claim.
    function verifier() external view returns (address);

    /// @notice The key of the claim, for example a signer address or a public key.
    function key() external view returns (bytes32);

    /// @notice Returns the ERC-1271 magic value if the transaction proves the claim `(verifier, key, hash)`.
    /// @dev The signature must be empty, otherwise the signature is invalid. Outside a frame transaction the call halts.
    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4);

    /// @notice Legacy ERC-1271 for Safe 1.3.0 and 1.4.1: returns `0x20c13b0b` if the transaction proves the claim
    /// `(verifier, key, keccak256(data))`, where `data` is the EIP-712 preimage of the Safe transaction hash.
    /// @dev The signature must be empty, otherwise the signature is invalid. Outside a frame transaction the call halts.
    function isValidSignature(bytes calldata data, bytes calldata signature) external view returns (bytes4);
}
