// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Text} from "../Text.sol";

/// Exposes the text rules to the tests.
contract TextProbe {
    function check(string calldata s, uint256 min, uint256 max, bool lines) external pure {
        Text.check(s, min, max, lines);
    }

    function hosts(string calldata s) external pure {
        Text.checkHosts(s);
    }

    function links(string calldata s, string calldata allowed) external pure {
        Text.checkLinks(s, allowed);
    }

    function contains(string calldata hay, string calldata needle) external pure returns (bool) {
        return Text.contains(hay, needle);
    }
}
