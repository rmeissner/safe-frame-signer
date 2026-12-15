// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.30;

/// @dev Stands in for `TXPARAM`, `FRAMEPARAM` and `HASCLAIM` in tests. The harness staticcalls this contract with
/// `kind ‖ a ‖ b ‖ c`: kind 0 is `TXPARAM(b)`, 1 is `FRAMEPARAM(index a, param b)`, 2 is `HASCLAIM(verifier a, key b, msg c)`.
contract MockFrame {
    /// @dev If set, every query reverts: proves that a code path touches no frame opcode.
    bool public revertOnQuery;

    mapping(uint256 => uint256) internal txParams;
    mapping(uint256 => mapping(uint256 => uint256)) internal frameParams;
    mapping(bytes32 => bool) internal claims;

    function setRevertOnQuery(bool value) external {
        revertOnQuery = value;
    }

    function setTxParam(uint256 param, uint256 value) external {
        txParams[param] = value;
    }

    function setFrameParam(uint256 index, uint256 param, uint256 value) external {
        frameParams[index][param] = value;
    }

    function setClaim(address verifier, bytes32 key, bytes32 msg_, bool proven) external {
        claims[keccak256(abi.encode(verifier, key, msg_))] = proven;
    }

    fallback() external {
        require(!revertOnQuery, "frame opcode used");
        (uint256 kind, uint256 a, uint256 b, uint256 c) = abi.decode(msg.data, (uint256, uint256, uint256, uint256));
        uint256 value;
        if (kind == 0) {
            value = txParams[b];
        } else if (kind == 1) {
            value = frameParams[a][b];
        } else {
            value = claims[keccak256(abi.encode(a, b, c))] ? 1 : 0;
        }
        assembly ("memory-safe") {
            mstore(0, value)
            return(0, 32)
        }
    }
}
