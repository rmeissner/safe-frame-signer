// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {Safe} from "@safe-global/safe-smart-account/contracts/Safe.sol";
import {SafeProxyFactory} from "@safe-global/safe-smart-account/contracts/proxies/SafeProxyFactory.sol";
import {Enum} from "@safe-global/safe-smart-account/contracts/libraries/Enum.sol";
import {FrameConstants} from "../src/libraries/FrameConstants.sol";
import {MockClaims} from "./mocks/MockClaims.sol";

/// @dev A Safe v1.5.0 with `FrameSigner` owners. The signers are built from the test harness, which reads the claims
/// from `MockClaims` instead of executing `HASCLAIM`.
/// TODO: Once Foundry supports EIP-8141 (frame transactions and `HASCLAIM`), deploy the production signers with
/// `FrameSignerFactory` and prove the claims in a proof frame instead of `MockClaims`; drop the harness then.
contract SafeIntegrationTest is Test {
    address internal constant MOCK_CLAIMS = 0xc1a1C1A1C1a1c1a1c1a1c1a1c1a1c1a1C1A1C1a1;
    address internal constant VERIFIER = FrameConstants.SECP256K1_VERIFIER;
    address payable internal constant RECIPIENT = payable(address(0xBEEF));

    MockClaims internal claims;
    SafeProxyFactory internal proxyFactory;
    Safe internal singleton;
    Safe internal safe;

    /// @dev The test owners: the key of a signer is its claim key, for an ECDSA owner it is the private key.
    address[] internal owners;
    mapping(address => uint256) internal ecdsaKeys;
    mapping(address => bytes32) internal claimKeys;

    function setUp() public {
        vm.etch(MOCK_CLAIMS, address(new MockClaims()).code);
        claims = MockClaims(MOCK_CLAIMS);
        proxyFactory = new SafeProxyFactory();
        singleton = new Safe();
    }

    function _newFrameSigner(bytes32 key) internal returns (address signer) {
        bytes memory code = bytes.concat(
            vm.parseJsonBytes(vm.readFile("out/FrameSignerHarness.yul/FrameSigner.json"), ".bytecode.object"),
            abi.encode(VERIFIER, key)
        );
        assembly ("memory-safe") {
            signer := create(0, add(code, 0x20), mload(code))
        }
        require(signer != address(0), "deploy failed");
        claimKeys[signer] = key;
        owners.push(signer);
    }

    function _newEcdsaOwner(string memory name) internal returns (address owner) {
        uint256 pk;
        (owner, pk) = makeAddrAndKey(name);
        ecdsaKeys[owner] = pk;
        owners.push(owner);
    }

    function _createSafe(uint256 threshold) internal {
        bytes memory setup = abi.encodeCall(
            Safe.setup, (owners, threshold, address(0), "", address(0), address(0), 0, payable(address(0)))
        );
        safe = Safe(payable(proxyFactory.createProxyWithNonce(address(singleton), setup, 0)));
        vm.deal(address(safe), 10 ether);
    }

    function _hash(uint256 value) internal view returns (bytes32) {
        return safe.getTransactionHash(
            RECIPIENT, value, "", Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), safe.nonce()
        );
    }

    function _exec(uint256 value, bytes memory signatures) internal returns (bool) {
        return safe.execTransaction(
            RECIPIENT, value, "", Enum.Operation.Call, 0, 0, 0, address(0), payable(address(0)), signatures
        );
    }

    /// @dev Signatures of `signers` (any order, sorted here) over `hash`: a contract signature (v = 0, r = owner,
    /// s = offset of the dynamic part) for a `FrameSigner`, `r ‖ s ‖ v` for an ECDSA owner. The dynamic part of a
    /// contract signature is a length word of 0, because a `FrameSigner` requires an empty signature.
    function _signatures(address[] memory signers, bytes32 hash) internal view returns (bytes memory staticPart) {
        for (uint256 i = 1; i < signers.length; i++) {
            for (uint256 j = i; j > 0 && signers[j - 1] > signers[j]; j--) {
                (signers[j - 1], signers[j]) = (signers[j], signers[j - 1]);
            }
        }
        bytes memory dynamicPart;
        for (uint256 i = 0; i < signers.length; i++) {
            if (ecdsaKeys[signers[i]] != 0) {
                (uint8 v, bytes32 r, bytes32 s) = vm.sign(ecdsaKeys[signers[i]], hash);
                staticPart = bytes.concat(staticPart, r, s, bytes1(v));
            } else {
                uint256 offset = signers.length * 65 + dynamicPart.length;
                staticPart = bytes.concat(staticPart, bytes32(uint256(uint160(signers[i]))), bytes32(offset), bytes1(0));
                dynamicPart = bytes.concat(dynamicPart, bytes32(0));
            }
        }
        return bytes.concat(staticPart, dynamicPart);
    }

    function _claim(address signer, bytes32 hash) internal {
        claims.set(VERIFIER, claimKeys[signer], hash, true);
    }

    function _one(address a) internal pure returns (address[] memory signers) {
        signers = new address[](1);
        signers[0] = a;
    }

    function _two(address a, address b) internal pure returns (address[] memory signers) {
        signers = new address[](2);
        (signers[0], signers[1]) = (a, b);
    }

    function test_ExecutesWithClaim() public {
        address signer = _newFrameSigner(bytes32(uint256(1)));
        _createSafe(1);

        bytes32 hash = _hash(1 ether);
        _claim(signer, hash);
        assertTrue(_exec(1 ether, _signatures(_one(signer), hash)));
        assertEq(RECIPIENT.balance, 1 ether);
        assertEq(safe.nonce(), 1);
    }

    function test_FailsWithoutClaim() public {
        address signer = _newFrameSigner(bytes32(uint256(1)));
        _createSafe(1);

        bytes32 hash = _hash(1 ether);
        bytes memory signatures = _signatures(_one(signer), hash);
        vm.expectRevert("GS024");
        _exec(1 ether, signatures);

        // A claim for another hash or another key does not help either.
        claims.set(VERIFIER, claimKeys[signer], keccak256("other"), true);
        claims.set(VERIFIER, bytes32(uint256(2)), hash, true);
        vm.expectRevert("GS024");
        _exec(1 ether, signatures);
        assertEq(RECIPIENT.balance, 0);
    }

    function test_FailsForSignerThatIsNotAnOwner() public {
        _newFrameSigner(bytes32(uint256(1)));
        _createSafe(1);
        address stranger = _newFrameSigner(bytes32(uint256(2)));

        bytes32 hash = _hash(1 ether);
        _claim(stranger, hash);
        vm.expectRevert("GS026");
        _exec(1 ether, _signatures(_one(stranger), hash));
    }

    function test_ThresholdTwoWithTwoFrameSigners() public {
        address a = _newFrameSigner(bytes32(uint256(1)));
        address b = _newFrameSigner(bytes32(uint256(2)));
        _createSafe(2);

        bytes32 hash = _hash(1 ether);
        bytes memory signatures = _signatures(_two(a, b), hash);

        // Only one claim: the second signer fails.
        _claim(a, hash);
        vm.expectRevert("GS024");
        _exec(1 ether, signatures);

        _claim(b, hash);
        assertTrue(_exec(1 ether, signatures));
        assertEq(RECIPIENT.balance, 1 ether);
    }

    function test_MixesFrameSignerAndEcdsaOwner() public {
        address frameSigner = _newFrameSigner(bytes32(uint256(1)));
        address ecdsaOwner = _newEcdsaOwner("ecdsa owner");
        _createSafe(2);

        bytes32 hash = _hash(1 ether);
        _claim(frameSigner, hash);
        assertTrue(_exec(1 ether, _signatures(_two(frameSigner, ecdsaOwner), hash)));
        assertEq(RECIPIENT.balance, 1 ether);
    }

    function test_ReplayFails() public {
        address signer = _newFrameSigner(bytes32(uint256(1)));
        _createSafe(1);

        bytes32 hash = _hash(1 ether);
        bytes memory signatures = _signatures(_one(signer), hash);
        _claim(signer, hash);
        assertTrue(_exec(1 ether, signatures));

        // The claim still holds, but the nonce changed the safeTxHash.
        assertTrue(_hash(1 ether) != hash);
        vm.expectRevert("GS024");
        _exec(1 ether, signatures);
        assertEq(RECIPIENT.balance, 1 ether);
    }
}
