// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.30;

import {Test} from "forge-std/Test.sol";
import {Safe} from "@safe-global/safe-smart-account/contracts/Safe.sol";

/// @dev Placeholder that checks the toolchain and that the pinned Safe sources compile.
contract SetupTest is Test {
    function test_SafeVersion() public {
        Safe safe = new Safe();
        assertEq(safe.VERSION(), "1.5.0");
    }
}
