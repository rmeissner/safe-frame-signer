// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {Safe} from "@safe-global/safe-smart-account/contracts/Safe.sol";
import {SafeProxyFactory} from "@safe-global/safe-smart-account/contracts/proxies/SafeProxyFactory.sol";
import {
    CompatibilityFallbackHandler
} from "@safe-global/safe-smart-account/contracts/handler/CompatibilityFallbackHandler.sol";
import {FrameSignerFactory} from "../src/FrameSignerFactory.sol";
import {FrameAccountFactory} from "../src/FrameAccountFactory.sol";

/// @notice Deploys Safe v1.5.0, the `FrameSignerFactory` and the `FrameAccountFactory` to the devnet and writes the
/// addresses to `deployments/devnet.json`. Run with `--broadcast`, see `docs/devnet.md`.
contract DeployDevnet is Script {
    function run() external {
        vm.startBroadcast();
        Safe singleton = new Safe();
        SafeProxyFactory proxyFactory = new SafeProxyFactory();
        CompatibilityFallbackHandler fallbackHandler = new CompatibilityFallbackHandler();
        FrameSignerFactory signerFactory = new FrameSignerFactory();
        FrameAccountFactory accountFactory = new FrameAccountFactory();
        vm.stopBroadcast();

        console.log("Safe singleton:", address(singleton));
        console.log("SafeProxyFactory:", address(proxyFactory));
        console.log("CompatibilityFallbackHandler:", address(fallbackHandler));
        console.log("FrameSignerFactory:", address(signerFactory));
        console.log("FrameAccountFactory:", address(accountFactory));

        string memory json = "deployment";
        vm.serializeAddress(json, "safeSingleton", address(singleton));
        vm.serializeAddress(json, "safeProxyFactory", address(proxyFactory));
        vm.serializeAddress(json, "fallbackHandler", address(fallbackHandler));
        vm.serializeAddress(json, "frameSignerFactory", address(signerFactory));
        string memory out = vm.serializeAddress(json, "frameAccountFactory", address(accountFactory));
        vm.createDir("deployments", true);
        vm.writeJson(out, "deployments/devnet.json");
    }
}
