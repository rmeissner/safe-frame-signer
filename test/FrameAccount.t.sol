// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {IFrameAccount} from "../src/interfaces/IFrameAccount.sol";
import {FrameConstants} from "../src/libraries/FrameConstants.sol";
import {MockFrame} from "./mocks/MockFrame.sol";

contract FrameAccountTest is Test {
    /// @dev Where `FrameAccountHarness.yul` looks for the frame data.
    address internal constant MOCK_FRAME = 0xf4A3E0F4a3e0F4A3e0f4a3E0F4a3E0F4A3E0f4a3;
    /// @dev First word returned by the harness `approve`, followed by the scope.
    uint256 internal constant APPROVE_MARKER = 0xa9907e;

    address internal constant VERIFIER = FrameConstants.SECP256K1_VERIFIER;
    bytes32 internal constant KEY = bytes32(uint256(uint160(0xA11CE)));
    bytes32 internal constant SIG_HASH = keccak256("sig hash");
    uint256 internal constant FRAME = 2;

    string internal constant HARNESS = "out/FrameAccountHarness.yul/FrameAccount.json";
    string internal constant PRODUCTION = "out/FrameAccount.yul/FrameAccount.json";

    MockFrame internal mock;
    address internal account;

    function setUp() public {
        vm.etch(MOCK_FRAME, address(new MockFrame()).code);
        mock = MockFrame(MOCK_FRAME);
        account = _deploy(HARNESS, abi.encode(VERIFIER, KEY));
        _setVerifyFrame(3);
    }

    function _creationCode(string memory artifact) internal view returns (bytes memory) {
        return vm.parseJsonBytes(vm.readFile(artifact), ".bytecode.object");
    }

    function _deploy(string memory artifact, bytes memory args) internal returns (address deployed) {
        bytes memory code = bytes.concat(_creationCode(artifact), args);
        assembly ("memory-safe") {
            deployed := create(0, add(code, 0x20), mload(code))
        }
    }

    /// @dev Current frame `FRAME` is a `VERIFY` frame with `scope`, and the key signed `SIG_HASH`.
    function _setVerifyFrame(uint256 scope) internal {
        mock.setTxParam(FrameConstants.TXPARAM_FRAME_INDEX, FRAME);
        mock.setTxParam(FrameConstants.TXPARAM_SIG_HASH, uint256(SIG_HASH));
        mock.setFrameParam(FRAME, FrameConstants.FRAMEPARAM_MODE, FrameConstants.FRAME_MODE_VERIFY);
        mock.setFrameParam(FRAME, FrameConstants.FRAMEPARAM_ALLOWED_SCOPE, scope);
        mock.setClaim(VERIFIER, KEY, SIG_HASH, true);
    }

    function _call(address from, bytes memory data) internal returns (bool ok, bytes memory ret) {
        vm.prank(from);
        (ok, ret) = account.call(data);
    }

    // --- Constructor and getters ---

    function test_Getters() public {
        assertEq(IFrameAccount(account).verifier(), VERIFIER);
        assertEq(IFrameAccount(account).key(), KEY);
        // From the entry point and with the mock failing: the getters touch no opcode.
        mock.setRevertOnQuery(true);
        vm.prank(FrameConstants.ENTRY_POINT);
        assertEq(IFrameAccount(account).key(), KEY);
        vm.prank(address(0xbeef));
        assertEq(IFrameAccount(account).verifier(), VERIFIER);
    }

    function test_ConstructorRejectsMalformedArgs() public {
        assertEq(_deploy(HARNESS, abi.encode(bytes32(uint256(1) << 160 | 1), KEY)), address(0), "dirty verifier");
        assertEq(_deploy(HARNESS, abi.encode(VERIFIER, bytes32(0))), address(0), "zero key");
        assertEq(_deploy(HARNESS, ""), address(0), "no args");
        assertEq(_deploy(HARNESS, abi.encode(VERIFIER, KEY, uint256(0))), address(0), "extra args");
        assertTrue(_deploy(HARNESS, abi.encode(VERIFIER, KEY)) != address(0));
    }

    function test_ConstructorRejectsValue() public {
        bytes memory code = bytes.concat(_creationCode(HARNESS), abi.encode(VERIFIER, KEY));
        address deployed;
        vm.deal(address(this), 1);
        assembly ("memory-safe") {
            deployed := create(1, add(code, 0x20), mload(code))
        }
        assertEq(deployed, address(0));
    }

    // --- VERIFY frame ---

    function test_VerifyApprovesAllowedScope() public {
        for (uint256 scope = 1; scope <= 3; scope++) {
            _setVerifyFrame(scope);
            (bool ok, bytes memory ret) = _call(FrameConstants.ENTRY_POINT, "");
            assertTrue(ok);
            assertEq(ret, abi.encode(APPROVE_MARKER, scope), "approved with the allowed scope");
        }
    }

    function test_VerifyRevertsWithoutClaim() public {
        mock.setClaim(VERIFIER, KEY, SIG_HASH, false);
        (bool ok,) = _call(FrameConstants.ENTRY_POINT, "");
        assertFalse(ok);
    }

    function test_VerifyRevertsForOtherClaims() public {
        mock.setClaim(VERIFIER, KEY, SIG_HASH, false);
        mock.setClaim(VERIFIER, KEY, keccak256("other hash"), true);
        (bool ok,) = _call(FrameConstants.ENTRY_POINT, "");
        assertFalse(ok, "other hash");
        mock.setClaim(VERIFIER, bytes32(uint256(KEY) + 1), SIG_HASH, true);
        (ok,) = _call(FrameConstants.ENTRY_POINT, "");
        assertFalse(ok, "other key");
        mock.setClaim(FrameConstants.P256_VERIFIER, KEY, SIG_HASH, true);
        (ok,) = _call(FrameConstants.ENTRY_POINT, "");
        assertFalse(ok, "other verifier");
    }

    function test_VerifyRevertsWithZeroScope() public {
        _setVerifyFrame(0);
        (bool ok,) = _call(FrameConstants.ENTRY_POINT, "");
        assertFalse(ok);
    }

    function test_VerifyRevertsWithCalldata() public {
        (bool ok,) = _call(FrameConstants.ENTRY_POINT, hex"00");
        assertFalse(ok);
        (ok,) = _call(FrameConstants.ENTRY_POINT, abi.encode(uint256(0)));
        assertFalse(ok);
    }

    // --- Everything else succeeds and does nothing ---

    function test_DefaultAndSenderFramesDoNothing() public {
        // DEFAULT (0) and SENDER (2) frames: the mode is not VERIFY, so the claim is not even checked.
        mock.setClaim(VERIFIER, KEY, SIG_HASH, false);
        for (uint256 mode = 0; mode <= 3; mode++) {
            if (mode == FrameConstants.FRAME_MODE_VERIFY) continue;
            mock.setFrameParam(FRAME, FrameConstants.FRAMEPARAM_MODE, mode);
            (bool ok, bytes memory ret) = _call(FrameConstants.ENTRY_POINT, abi.encode(uint256(1)));
            assertTrue(ok);
            assertEq(ret.length, 0);
        }
        // SENDER frame calling the account: the caller is the account itself.
        (bool ok2, bytes memory ret2) = _call(account, hex"1234");
        assertTrue(ok2);
        assertEq(ret2.length, 0);
    }

    function test_OtherCallersTouchNoOpcode() public {
        mock.setRevertOnQuery(true);
        address[3] memory callers = [address(0xbeef), VERIFIER, address(this)];
        bytes[4] memory datas = [bytes(""), hex"00", hex"2b7ac3", abi.encodeWithSelector(0x2b7ac3f3, uint256(1))];
        for (uint256 i = 0; i < callers.length; i++) {
            for (uint256 j = 0; j < datas.length; j++) {
                (bool ok, bytes memory ret) = _call(callers[i], datas[j]);
                assertTrue(ok);
                assertEq(ret.length, 0);
            }
        }
    }

    function test_AcceptsEth() public {
        mock.setRevertOnQuery(true);
        vm.deal(address(0xbeef), 3 ether);
        vm.prank(address(0xbeef));
        (bool ok,) = account.call{value: 1 ether}("");
        assertTrue(ok);
        assertEq(account.balance, 1 ether);
        vm.prank(address(0xbeef));
        (ok,) = account.call{value: 1 ether}(hex"deadbeef");
        assertTrue(ok);
        assertEq(account.balance, 2 ether);
    }

    // --- Production object ---

    function test_ProductionContainsFrameOpcodes() public {
        address prod = _deploy(PRODUCTION, abi.encode(VERIFIER, KEY));
        bytes memory code = prod.code;
        assertTrue(_hasOpcode(code, FrameConstants.TXPARAM_OPCODE), "TXPARAM");
        assertTrue(_hasOpcode(code, FrameConstants.FRAMEPARAM_OPCODE), "FRAMEPARAM");
        assertTrue(_hasOpcode(code, FrameConstants.HASCLAIM_OPCODE), "HASCLAIM");
        assertTrue(_hasOpcode(code, FrameConstants.APPROVE_OPCODE), "APPROVE");
        bytes memory harness = account.code;
        assertFalse(_hasOpcode(harness, FrameConstants.TXPARAM_OPCODE), "harness has TXPARAM");
        assertFalse(_hasOpcode(harness, FrameConstants.FRAMEPARAM_OPCODE), "harness has FRAMEPARAM");
        assertFalse(_hasOpcode(harness, FrameConstants.HASCLAIM_OPCODE), "harness has HASCLAIM");
        assertFalse(_hasOpcode(harness, FrameConstants.APPROVE_OPCODE), "harness has APPROVE");
    }

    function test_ProductionHaltsForEntryPointOutsideFrameTransaction() public {
        address prod = _deploy(PRODUCTION, abi.encode(VERIFIER, KEY));
        vm.prank(FrameConstants.ENTRY_POINT);
        (bool ok,) = prod.call{gas: 100_000}("");
        assertFalse(ok, "TXPARAM halts in revm");
    }

    function test_ProductionOtherCallersSucceed() public {
        address prod = _deploy(PRODUCTION, abi.encode(VERIFIER, KEY));
        vm.deal(address(0xbeef), 1 ether);
        vm.startPrank(address(0xbeef));
        (bool ok, bytes memory ret) = prod.call("");
        assertTrue(ok, "empty calldata");
        assertEq(ret.length, 0);
        (ok, ret) = prod.call{value: 1 ether}("");
        assertTrue(ok, "ETH");
        assertEq(prod.balance, 1 ether);
        (ok,) = prod.call(hex"deadbeef");
        assertTrue(ok, "any calldata");
        vm.stopPrank();
        assertEq(IFrameAccount(prod).verifier(), VERIFIER);
        assertEq(IFrameAccount(prod).key(), KEY);
    }

    /// @dev Scans for `opcode` while skipping PUSH data.
    function _hasOpcode(bytes memory code, uint8 opcode) internal pure returns (bool) {
        for (uint256 i = 0; i < code.length; i++) {
            uint8 op = uint8(code[i]);
            if (op == opcode) return true;
            if (op >= 0x60 && op <= 0x7f) i += op - 0x5f;
        }
        return false;
    }
}
