// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {FrameAccountFactory} from "../src/FrameAccountFactory.sol";
import {FrameAccountCode} from "../src/generated/FrameAccountCode.sol";
import {IFrameAccount} from "../src/interfaces/IFrameAccount.sol";
import {FrameConstants} from "../src/libraries/FrameConstants.sol";

contract FrameAccountFactoryTest is Test {
    address internal constant VERIFIER = FrameConstants.SECP256K1_VERIFIER;
    bytes32 internal constant KEY = bytes32(uint256(uint160(0xA11CE)));

    event FrameAccountDeployed(address indexed account, address indexed verifier, bytes32 indexed key);

    FrameAccountFactory internal factory;

    function setUp() public {
        factory = new FrameAccountFactory();
    }

    function test_EmbeddedCreationCodeMatchesArtifact() public view {
        bytes memory artifact =
            vm.parseJsonBytes(vm.readFile("out/FrameAccount.yul/FrameAccount.json"), ".bytecode.object");
        assertEq(FrameAccountCode.CREATION_CODE, artifact);
    }

    function test_DeployMatchesPrediction() public {
        address predicted = factory.predict(VERIFIER, KEY);
        assertEq(predicted.code.length, 0);

        vm.expectEmit(true, true, true, true, address(factory));
        emit FrameAccountDeployed(predicted, VERIFIER, KEY);
        address account = factory.deploy(VERIFIER, KEY);

        assertEq(account, predicted);
        assertGt(account.code.length, 0);
        assertEq(IFrameAccount(account).verifier(), VERIFIER);
        assertEq(IFrameAccount(account).key(), KEY);
    }

    function test_DeployedCodeEqualsDirectDeployment() public {
        bytes memory initCode = abi.encodePacked(FrameAccountCode.CREATION_CODE, abi.encode(VERIFIER, KEY));
        address direct;
        assembly ("memory-safe") {
            direct := create(0, add(initCode, 0x20), mload(initCode))
        }
        assertGt(direct.code.length, 0);
        assertEq(factory.deploy(VERIFIER, KEY).code, direct.code);
    }

    function test_PredictionIsCreate2WithSaltZero() public view {
        bytes memory initCode = abi.encodePacked(FrameAccountCode.CREATION_CODE, abi.encode(VERIFIER, KEY));
        assertEq(
            factory.predict(VERIFIER, KEY), vm.computeCreate2Address(bytes32(0), keccak256(initCode), address(factory))
        );
    }

    function test_DeployIsIdempotent() public {
        address first = factory.deploy(VERIFIER, KEY);
        vm.recordLogs();
        address second = factory.deploy(VERIFIER, KEY);
        assertEq(second, first);
        assertEq(vm.getRecordedLogs().length, 0, "no event on the second deploy");
    }

    function test_DifferentKeysAndVerifiersGiveDifferentAddresses() public {
        address base = factory.deploy(VERIFIER, KEY);
        address otherKey = factory.deploy(VERIFIER, bytes32(uint256(KEY) + 1));
        address otherVerifier = factory.deploy(FrameConstants.P256_VERIFIER, KEY);
        assertTrue(base != otherKey && base != otherVerifier && otherKey != otherVerifier);
        assertEq(IFrameAccount(otherVerifier).verifier(), FrameConstants.P256_VERIFIER);
        assertEq(IFrameAccount(otherKey).key(), bytes32(uint256(KEY) + 1));
    }

    function test_AddressDependsOnFactory() public {
        assertTrue(new FrameAccountFactory().predict(VERIFIER, KEY) != factory.predict(VERIFIER, KEY));
    }

    /// @dev A dirty verifier cannot be passed through the typed ABI; the account constructor rejects it directly.
    function test_DeployRevertsOnInvalidArguments() public {
        vm.expectRevert(FrameAccountFactory.DeploymentFailed.selector);
        factory.deploy(VERIFIER, bytes32(0));
    }
}
