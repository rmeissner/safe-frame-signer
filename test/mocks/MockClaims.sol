// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.30;

/// @dev Stands in for `HASCLAIM` in tests: the harness staticcalls this contract with `verifier ‖ key ‖ msg`.
contract MockClaims {
    mapping(bytes32 => bool) internal claims;

    function set(address verifier, bytes32 key, bytes32 msg_, bool proven) external {
        claims[_id(bytes32(uint256(uint160(verifier))), key, msg_)] = proven;
    }

    fallback() external {
        (bytes32 verifier, bytes32 key, bytes32 hash) = abi.decode(msg.data, (bytes32, bytes32, bytes32));
        bool proven = claims[_id(verifier, key, hash)];
        assembly ("memory-safe") {
            mstore(0, proven)
            return(0, 32)
        }
    }

    function _id(bytes32 verifier, bytes32 key, bytes32 msg_) internal pure returns (bytes32) {
        return keccak256(abi.encode(verifier, key, msg_));
    }
}
