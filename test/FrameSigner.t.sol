// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {IFrameSigner} from "../src/interfaces/IFrameSigner.sol";
import {FrameConstants} from "../src/libraries/FrameConstants.sol";
import {MockClaims} from "./mocks/MockClaims.sol";

contract FrameSignerTest is Test {
    /// @dev Where `FrameSignerHarness.yul` looks for the claims.
    address internal constant MOCK_CLAIMS = 0xc1a1C1A1C1a1c1a1c1a1c1a1c1a1c1a1C1A1C1a1;

    address internal constant VERIFIER = FrameConstants.SECP256K1_VERIFIER;
    bytes32 internal constant KEY = bytes32(uint256(uint160(0xA11CE)));
    bytes32 internal constant HASH = keccak256("safe tx hash");

    bytes4 internal constant SELECTOR_HASH = 0x1626ba7e;
    bytes4 internal constant SELECTOR_LEGACY = 0x20c13b0b;
    bytes4 internal constant MAGIC_HASH = FrameConstants.ERC1271_MAGIC_VALUE;
    bytes4 internal constant MAGIC_LEGACY = FrameConstants.LEGACY_ERC1271_MAGIC_VALUE;
    bytes4 internal constant INVALID = FrameConstants.ERC1271_INVALID_VALUE;

    // Forge's artifacts for Yul objects have a null ABI, which `vm.getCode` cannot parse: read the bytecode directly.
    string internal constant HARNESS = "out/FrameSignerHarness.yul/FrameSigner.json";
    string internal constant PRODUCTION = "out/FrameSigner.yul/FrameSigner.json";

    MockClaims internal claims;
    IFrameSigner internal signer;

    function setUp() public {
        vm.etch(MOCK_CLAIMS, address(new MockClaims()).code);
        claims = MockClaims(MOCK_CLAIMS);
        signer = IFrameSigner(_deploy(HARNESS, abi.encode(VERIFIER, KEY)));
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

    function test_ValidWithClaim() public {
        claims.set(VERIFIER, KEY, HASH, true);
        assertEq(signer.isValidSignature(HASH, ""), FrameConstants.ERC1271_MAGIC_VALUE);
    }

    function test_InvalidWithoutClaim() public view {
        assertEq(signer.isValidSignature(HASH, ""), FrameConstants.ERC1271_INVALID_VALUE);
    }

    function test_InvalidAfterClaimRemoved() public {
        claims.set(VERIFIER, KEY, HASH, true);
        claims.set(VERIFIER, KEY, HASH, false);
        assertEq(signer.isValidSignature(HASH, ""), FrameConstants.ERC1271_INVALID_VALUE);
    }

    function test_InvalidForOtherClaims() public {
        claims.set(FrameConstants.P256_VERIFIER, KEY, HASH, true);
        claims.set(VERIFIER, bytes32(uint256(KEY) + 1), HASH, true);
        claims.set(VERIFIER, KEY, keccak256("other"), true);
        assertEq(signer.isValidSignature(HASH, ""), FrameConstants.ERC1271_INVALID_VALUE);
    }

    function test_ReturnsAbiEncodedBytes4() public {
        claims.set(VERIFIER, KEY, HASH, true);
        (bool ok, bytes memory ret) = address(signer).staticcall(abi.encodeWithSelector(SELECTOR_HASH, HASH, bytes("")));
        assertTrue(ok);
        assertEq(ret, abi.encode(FrameConstants.ERC1271_MAGIC_VALUE));
    }

    function test_Getters() public view {
        assertEq(signer.verifier(), VERIFIER);
        assertEq(signer.key(), KEY);
    }

    function test_RevertsOnUnknownSelector() public {
        (bool ok,) = address(signer).call(abi.encodeWithSignature("owner()"));
        assertFalse(ok);
        (ok,) = address(signer).call("");
        assertFalse(ok);
        (ok,) = address(signer).call(hex"1626ba");
        assertFalse(ok);
    }

    // --- isValidSignature(bytes32,bytes) ---

    function test_Hash_RevertsOnShortCalldata() public {
        claims.set(VERIFIER, KEY, HASH, true);
        bytes memory valid = abi.encodeWithSelector(SELECTOR_HASH, HASH, bytes(""));
        for (uint256 i = 0; i < 100; i++) {
            (bool ok,) = address(signer).call(_truncate(valid, i));
            assertFalse(ok, "short calldata reverts");
        }
    }

    function test_Hash_InvalidWithSignature() public {
        claims.set(VERIFIER, KEY, HASH, true);
        assertEq(signer.isValidSignature(HASH, hex"1234"), FrameConstants.ERC1271_INVALID_VALUE);
        assertEq(signer.isValidSignature(HASH, new bytes(32)), FrameConstants.ERC1271_INVALID_VALUE);
    }

    function test_Hash_InvalidIfNotCanonical() public {
        claims.set(VERIFIER, KEY, HASH, true);
        // Offset 0x60 with padding, an empty signature and trailing bytes.
        assertEq(_call(abi.encodePacked(SELECTOR_HASH, HASH, uint256(0x60), uint256(0), uint256(0))), INVALID);
        assertEq(_call(abi.encodePacked(SELECTOR_HASH, HASH, uint256(0x20), uint256(0))), INVALID);
        assertEq(_call(abi.encodePacked(SELECTOR_HASH, HASH, uint256(0x40), uint256(0), uint8(0))), INVALID);
        assertEq(_call(abi.encodePacked(SELECTOR_HASH, HASH, uint256(0x40), uint256(1))), INVALID);
        assertEq(_call(abi.encodePacked(SELECTOR_HASH, HASH, uint256(0x40), uint256(0))), MAGIC_HASH);
    }

    // --- isValidSignature(bytes,bytes), legacy ---

    /// @dev txHashData of Safe 1.3.0 and 1.4.1: 0x1901 || domainSeparator || safeTxStructHash.
    function _txHashData() internal pure returns (bytes memory) {
        return abi.encodePacked(bytes2(0x1901), keccak256("domain separator"), keccak256("safe tx struct hash"));
    }

    function _legacy(bytes memory data, bytes memory signature) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(SELECTOR_LEGACY, data, signature);
    }

    function test_Legacy_ValidWithClaimOnDataHash() public {
        bytes memory data = _txHashData();
        assertEq(data.length, 66);
        assertEq(_call(_legacy(data, "")), INVALID);
        claims.set(VERIFIER, KEY, keccak256(data), true);
        assertEq(_call(_legacy(data, "")), MAGIC_LEGACY);
        (bool ok, bytes memory ret) = address(signer).staticcall(_legacy(data, ""));
        assertTrue(ok);
        assertEq(ret, abi.encode(MAGIC_LEGACY));
    }

    function test_Legacy_InvalidWithClaimOnData() public {
        bytes memory data = _txHashData();
        claims.set(VERIFIER, KEY, bytes32(data), true);
        claims.set(VERIFIER, KEY, keccak256(abi.encode(data)), true);
        assertEq(_call(_legacy(data, "")), INVALID);
    }

    function test_Legacy_Padding() public {
        uint256[5] memory lengths = [uint256(0), 31, 32, 33, 64];
        for (uint256 i = 0; i < lengths.length; i++) {
            bytes memory data = new bytes(lengths[i]);
            for (uint256 j = 0; j < data.length; j++) {
                data[j] = bytes1(uint8(j + 1));
            }
            assertEq(_call(_legacy(data, "")), INVALID);
            claims.set(VERIFIER, KEY, keccak256(data), true);
            assertEq(_call(_legacy(data, "")), MAGIC_LEGACY, "padding");
        }
    }

    function test_Legacy_InvalidWithSignature() public {
        bytes memory data = _txHashData();
        claims.set(VERIFIER, KEY, keccak256(data), true);
        assertEq(_call(_legacy(data, hex"1234")), INVALID);
        assertEq(_call(_legacy(data, new bytes(32))), INVALID);
    }

    function test_Legacy_InvalidIfNotCanonical() public {
        bytes memory data = _txHashData();
        claims.set(VERIFIER, KEY, keccak256(data), true);
        bytes memory padded = abi.encodePacked(data, new bytes(30));
        // Canonical: 0x40, 0xc0 (= 0x60 + 96), len 66, data padded to 96 bytes, signature length 0.
        assertEq(
            _call(abi.encodePacked(SELECTOR_LEGACY, uint256(0x40), uint256(0xc0), uint256(66), padded, uint256(0))),
            MAGIC_LEGACY
        );
        // Wrong data offset.
        assertEq(
            _call(abi.encodePacked(SELECTOR_LEGACY, uint256(0x60), uint256(0xc0), uint256(66), padded, uint256(0))),
            INVALID
        );
        // Wrong signature offset.
        assertEq(
            _call(abi.encodePacked(SELECTOR_LEGACY, uint256(0x40), uint256(0xe0), uint256(66), padded, uint256(0))),
            INVALID
        );
        // Trailing bytes.
        assertEq(
            _call(
                abi.encodePacked(
                    SELECTOR_LEGACY, uint256(0x40), uint256(0xc0), uint256(66), padded, uint256(0), uint8(0)
                )
            ),
            INVALID
        );
        // Data length larger than the calldata, including values that overflow offset arithmetic.
        uint256[3] memory lengths = [uint256(1000), type(uint256).max - 30, type(uint256).max];
        for (uint256 i = 0; i < lengths.length; i++) {
            assertEq(
                _call(abi.encodePacked(SELECTOR_LEGACY, uint256(0x40), uint256(0xc0), lengths[i], padded, uint256(0))),
                INVALID
            );
        }
    }

    function test_Legacy_RevertsOnShortCalldata() public {
        bytes memory data = _txHashData();
        claims.set(VERIFIER, KEY, keccak256(data), true);
        bytes memory valid = _legacy(data, "");
        for (uint256 i = 0; i < 100; i++) {
            (bool ok,) = address(signer).call(_truncate(valid, i));
            assertFalse(ok, "short calldata reverts");
        }
        // Truncated further: the word of the signature length is missing, which is not canonical.
        assertEq(_call(_truncate(valid, valid.length - 1)), INVALID);
    }

    function _call(bytes memory data) internal view returns (bytes4 result) {
        (bool ok, bytes memory ret) = address(signer).staticcall(data);
        assertTrue(ok, "call reverted");
        assertEq(ret.length, 32);
        result = bytes4(abi.decode(ret, (bytes32)));
        assertEq(uint256(bytes32(ret)) << 32, 0, "dirty bytes");
    }

    function _truncate(bytes memory data, uint256 length) internal pure returns (bytes memory out) {
        out = new bytes(length);
        for (uint256 i = 0; i < length; i++) {
            out[i] = data[i];
        }
    }

    function test_RevertsOnValue() public {
        vm.deal(address(this), 1 ether);
        (bool ok,) = address(signer).call{value: 1}(abi.encodeCall(signer.key, ()));
        assertFalse(ok);
        (ok,) = address(signer).call{value: 1}(abi.encodeWithSelector(SELECTOR_HASH, HASH, bytes("")));
        assertFalse(ok);
    }

    function test_ConstructorRejectsMalformedArgs() public {
        string memory artifact = HARNESS;
        // Dirty upper bytes of the verifier.
        assertEq(_deploy(artifact, abi.encode(bytes32(uint256(1) << 160 | 1), KEY)), address(0));
        // Zero key.
        assertEq(_deploy(artifact, abi.encode(VERIFIER, bytes32(0))), address(0));
        // Missing or extra input.
        assertEq(_deploy(artifact, ""), address(0));
        assertEq(_deploy(artifact, abi.encode(VERIFIER, KEY, uint256(0))), address(0));
        // Well-formed input.
        assertTrue(_deploy(artifact, abi.encode(VERIFIER, KEY)) != address(0));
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

    // --- Production object ---

    function test_ProductionContainsHasClaimOpcode() public {
        address prod = _deploy(PRODUCTION, abi.encode(VERIFIER, KEY));
        assertTrue(_hasOpcode(prod.code, FrameConstants.HASCLAIM_OPCODE), "production code has HASCLAIM");
        assertFalse(_hasOpcode(address(signer).code, FrameConstants.HASCLAIM_OPCODE), "harness code has no HASCLAIM");
    }

    function test_ProductionHaltsOutsideFrameTransaction() public {
        address prod = _deploy(PRODUCTION, abi.encode(VERIFIER, KEY));
        claims.set(VERIFIER, KEY, HASH, true);
        (bool ok,) = prod.staticcall{gas: 100_000}(abi.encodeWithSelector(SELECTOR_HASH, HASH, bytes("")));
        assertFalse(ok, "unknown opcode halts, so a Safe sees an invalid signature");
        // The getters do not use HASCLAIM.
        assertEq(IFrameSigner(prod).verifier(), VERIFIER);
        assertEq(IFrameSigner(prod).key(), KEY);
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
