// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.30;

import {FrameAccountCode} from "./generated/FrameAccountCode.sol";

/// @notice Deploys `FrameAccount` contracts at deterministic addresses that depend only on `(verifier, key)`.
/// @dev Keeps no storage, as EIP-8141 requires of a factory called in a deploy frame.
contract FrameAccountFactory {
    event FrameAccountDeployed(address indexed account, address indexed verifier, bytes32 indexed key);

    error DeploymentFailed();

    /// @notice Deploys the account for `(verifier, key)` with `CREATE2` and salt 0, or returns the existing one.
    /// @dev The constructor of the account rejects a verifier that is not an address and a zero key.
    function deploy(address verifier, bytes32 key) external returns (address account) {
        account = predict(verifier, key);
        if (account.code.length != 0) return account;

        bytes memory initCode = _initCode(verifier, key);
        address deployed;
        assembly ("memory-safe") {
            deployed := create2(0, add(initCode, 0x20), mload(initCode), 0)
        }
        if (deployed != account) revert DeploymentFailed();
        emit FrameAccountDeployed(account, verifier, key);
    }

    /// @notice The address of the account for `(verifier, key)`, whether it is deployed or not.
    function predict(address verifier, bytes32 key) public view returns (address) {
        bytes32 hash =
            keccak256(abi.encodePacked(bytes1(0xff), address(this), bytes32(0), keccak256(_initCode(verifier, key))));
        return address(uint160(uint256(hash)));
    }

    function _initCode(address verifier, bytes32 key) internal pure returns (bytes memory) {
        return abi.encodePacked(FrameAccountCode.CREATION_CODE, abi.encode(verifier, key));
    }
}
