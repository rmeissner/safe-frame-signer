// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.30;

import {Script, console} from "forge-std/Script.sol";
import {Safe} from "@safe-global/safe-smart-account/contracts/Safe.sol";
import {SafeProxyFactory} from "@safe-global/safe-smart-account/contracts/proxies/SafeProxyFactory.sol";
import {
    CompatibilityFallbackHandler
} from "@safe-global/safe-smart-account/contracts/handler/CompatibilityFallbackHandler.sol";
import {FrameSignerFactory} from "../src/FrameSignerFactory.sol";

/// @notice Deploys Safe v1.5.0 and the `FrameSignerFactory` to the devnet and writes the addresses to
/// `deployments/devnet.json`. Run with `--broadcast`, see `docs/devnet.md`.
contract DeployDevnet is Script {
    function run() external {
        vm.startBroadcast();
        Safe singleton = new Safe();
        SafeProxyFactory proxyFactory = new SafeProxyFactory();
        CompatibilityFallbackHandler fallbackHandler = new CompatibilityFallbackHandler();
        FrameSignerFactory signerFactory = new FrameSignerFactory();
        vm.stopBroadcast();

        console.log("Safe singleton:", address(singleton));
        console.log("SafeProxyFactory:", address(proxyFactory));
        console.log("CompatibilityFallbackHandler:", address(fallbackHandler));
        console.log("FrameSignerFactory:", address(signerFactory));

        string memory json = "deployment";
        vm.serializeAddress(json, "safeSingleton", address(singleton));
        vm.serializeAddress(json, "safeProxyFactory", address(proxyFactory));
        vm.serializeAddress(json, "fallbackHandler", address(fallbackHandler));
        string memory out = vm.serializeAddress(json, "frameSignerFactory", address(signerFactory));
        vm.createDir("deployments", true);
        vm.writeJson(out, "deployments/devnet.json");
    }
}
