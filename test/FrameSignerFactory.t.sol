// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {FrameSignerFactory} from "../src/FrameSignerFactory.sol";
import {FrameSignerCode} from "../src/generated/FrameSignerCode.sol";
import {IFrameSigner} from "../src/interfaces/IFrameSigner.sol";
import {FrameConstants} from "../src/libraries/FrameConstants.sol";

contract FrameSignerFactoryTest is Test {
    address internal constant VERIFIER = FrameConstants.SECP256K1_VERIFIER;
    bytes32 internal constant KEY = bytes32(uint256(uint160(0xA11CE)));

    event FrameSignerDeployed(address indexed signer, address indexed verifier, bytes32 indexed key);

    FrameSignerFactory internal factory;

    function setUp() public {
        factory = new FrameSignerFactory();
    }

    function test_EmbeddedCreationCodeMatchesArtifact() public view {
        bytes memory artifact =
            vm.parseJsonBytes(vm.readFile("out/FrameSigner.yul/FrameSigner.json"), ".bytecode.object");
        assertEq(FrameSignerCode.CREATION_CODE, artifact);
    }

    function test_DeployMatchesPrediction() public {
        address predicted = factory.predict(VERIFIER, KEY);
        assertEq(predicted.code.length, 0);

        vm.expectEmit(true, true, true, true, address(factory));
        emit FrameSignerDeployed(predicted, VERIFIER, KEY);
        address signer = factory.deploy(VERIFIER, KEY);

        assertEq(signer, predicted);
        assertGt(signer.code.length, 0);
        assertEq(IFrameSigner(signer).verifier(), VERIFIER);
        assertEq(IFrameSigner(signer).key(), KEY);
    }

    function test_PredictionIsCreate2WithSaltZero() public view {
        bytes memory initCode = abi.encodePacked(FrameSignerCode.CREATION_CODE, abi.encode(VERIFIER, KEY));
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
        assertEq(IFrameSigner(otherVerifier).verifier(), FrameConstants.P256_VERIFIER);
        assertEq(IFrameSigner(otherKey).key(), bytes32(uint256(KEY) + 1));
    }

    function test_AddressDependsOnFactory() public {
        assertTrue(new FrameSignerFactory().predict(VERIFIER, KEY) != factory.predict(VERIFIER, KEY));
    }

    function test_DeployRevertsOnInvalidArguments() public {
        vm.expectRevert(FrameSignerFactory.DeploymentFailed.selector);
        factory.deploy(VERIFIER, bytes32(0));
    }
}
