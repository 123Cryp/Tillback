// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Text rules, checked on chain so that every reader sees the same bytes. Only printable ASCII is allowed: no
/// lookalike letters, invisible characters or unusual line breaks can reach a validator or a page.
library Text {
    error BadText();
    error BadHost();
    error BadLink();

    uint256 internal constant MAX_HOSTS = 5;
    uint256 internal constant MAX_LINKS = 3;
    uint256 internal constant MAX_LINK_CHARS = 200;

    function check(string memory s, uint256 min, uint256 max, bool lines) internal pure {
        bytes memory b = bytes(s);
        if (b.length < min || b.length > max) revert BadText();
        bool visible = min == 0;
        for (uint256 i = 0; i < b.length; ++i) {
            uint8 c = uint8(b[i]);
            if (c > 0x20 && c < 0x7f) visible = true;
            else if (c != 0x20 && !(lines && c == 0x0a)) revert BadText();
        }
        if (!visible) revert BadText();
    }

    /// True if `needle` stands in `hay` word for word. Compares by hash wherever the first bytes fit, so that a text of
    /// endless repeats cannot make a claim too expensive.
    function contains(string memory hay, string memory needle) internal pure returns (bool) {
        uint256 h = bytes(hay).length;
        uint256 n = bytes(needle).length;
        if (n == 0 || n > h) return false;
        uint256 mask = n >= 32 ? type(uint256).max : ~(type(uint256).max >> (8 * n));
        bytes32 whole = keccak256(bytes(needle));
        for (uint256 i = 0; i + n <= h; ++i) {
            bool same;
            // Reads at most 32 bytes past the text. They are masked out or part of the compared range.
            assembly ("memory-safe") {
                same := iszero(and(xor(mload(add(add(hay, 32), i)), mload(add(needle, 32))), mask))
            }
            if (!same) continue;
            assembly ("memory-safe") {
                same := eq(keccak256(add(add(hay, 32), i), n), whole)
            }
            if (same) return true;
        }
        return false;
    }

    /// Comma-separated lowercase host names. An empty list means that no links are accepted.
    function checkHosts(string memory s) internal pure {
        bytes memory b = bytes(s);
        if (b.length == 0) return;
        if (b.length > 320) revert BadHost();
        uint256 count = 0;
        uint256 start = 0;
        for (uint256 i = 0; i <= b.length; ++i) {
            if (i == b.length || b[i] == ",") {
                _checkHost(b, start, i);
                if (++count > MAX_HOSTS) revert BadHost();
                start = i + 1;
            }
        }
    }

    function _checkHost(bytes memory b, uint256 start, uint256 end) private pure {
        if (end < start + 4 || end - start > 100) revert BadHost();
        uint256 labels = 1;
        uint256 labelStart = start;
        for (uint256 i = start; i < end; ++i) {
            bytes1 c = b[i];
            if (c == ".") {
                if (i == labelStart || b[i - 1] == "-") revert BadHost();
                ++labels;
                labelStart = i + 1;
            } else if (c == "-") {
                if (i == labelStart) revert BadHost();
            } else if (!_lower(c) && !_digit(c)) {
                revert BadHost();
            }
        }
        // The last label starts with a letter, so an address such as 127.0.0.1 or 127.0.0.0x1 is not a host name.
        if (labels < 2 || end < labelStart + 2 || b[end - 1] == "-" || !_lower(b[labelStart])) revert BadHost();
    }

    /// Up to three links, one per line: https://host/path or https://host/path#12, where 12 is a page the court saved.
    function checkLinks(string memory links, string memory hosts) internal pure {
        bytes memory b = bytes(links);
        if (b.length == 0) return;
        bytes memory allowed = bytes(hosts);
        if (allowed.length == 0) revert BadLink();
        uint256 count = 0;
        uint256 start = 0;
        for (uint256 i = 0; i <= b.length; ++i) {
            if (i == b.length || b[i] == 0x0a) {
                _checkLink(b, start, i, allowed);
                if (++count > MAX_LINKS) revert BadLink();
                start = i + 1;
            }
        }
    }

    function _checkLink(bytes memory b, uint256 start, uint256 end, bytes memory allowed) private pure {
        bytes memory scheme = "https://";
        if (end < start + 12 || end - start > MAX_LINK_CHARS) revert BadLink();
        for (uint256 i = 0; i < 8; ++i) if (b[start + i] != scheme[i]) revert BadLink();
        uint256 host = start + 8;
        uint256 path = host;
        while (path < end && b[path] != "/") ++path;
        if (path == end || !_listed(b, host, path, allowed)) revert BadLink();
        uint256 mark = 0;
        for (uint256 i = path; i < end; ++i) {
            bytes1 c = b[i];
            if (mark != 0) {
                if (!_digit(c) || i - mark > 9 || b[mark + 1] == "0") revert BadLink();
            } else if (c == "#") {
                mark = i;
            } else if (c == "/") {
                // One spelling per page: no "//" and no "/." segments.
                if (i + 1 < end && (b[i + 1] == "/" || b[i + 1] == ".")) revert BadLink();
            } else if (!_lower(c) && !_digit(c) && !(c >= "A" && c <= "Z") && c != "-" && c != "_" && c != ".") {
                revert BadLink();
            }
        }
        if (mark != 0 && mark + 1 == end) revert BadLink();
    }

    function _listed(bytes memory b, uint256 from, uint256 to, bytes memory allowed) private pure returns (bool) {
        uint256 start = 0;
        for (uint256 i = 0; i <= allowed.length; ++i) {
            if (i == allowed.length || allowed[i] == ",") {
                if (i - start == to - from) {
                    uint256 j = 0;
                    while (j < i - start && allowed[start + j] == b[from + j]) ++j;
                    if (j == i - start) return true;
                }
                start = i + 1;
            }
        }
        return false;
    }

    function _lower(bytes1 c) private pure returns (bool) {
        return c >= "a" && c <= "z";
    }

    function _digit(bytes1 c) private pure returns (bool) {
        return c >= "0" && c <= "9";
    }
}
