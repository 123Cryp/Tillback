// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IRefundProtocol, ITillbackSeat, Policy} from "./Interfaces.sol";
import {Text} from "./Text.sol";
import {Till} from "./Till.sol";

/// Opens Tills and keeps every version of every refund policy as text on chain. Old versions never change.
contract TillFactory {
    uint32 public constant MIN_LOCK = 1 hours;
    uint32 public constant MAX_LOCK = 90 days;
    uint32 public constant MIN_CLAIM_WINDOW = 30 minutes;
    /// A claim window closes at least this long before the release, so claiming and withdrawing never overlap.
    uint32 public constant CLAIM_GAP = 10 minutes;
    uint32 public constant MIN_ANSWER = 15 minutes;
    uint32 public constant MAX_ANSWER = 7 days;
    uint256 public constant MIN_POLICY_CHARS = 40;
    uint256 public constant MAX_POLICY_CHARS = 4000;

    IRefundProtocol public immutable protocol;
    ITillbackSeat public immutable seat;

    address[] public tills;
    mapping(address => address) public ownerOf;
    mapping(address => string) public nameOf;
    mapping(address => uint32) public liveVersion;
    mapping(address => mapping(uint32 => Policy)) private _policies;

    event TillOpened(address indexed till, address indexed shop, string name);
    event PolicyPublished(address indexed till, uint32 indexed version, uint32 lock, bool refundByDefault);

    error OnlyShop();
    error BadLock();
    error BadClaimWindow();
    error BadAnswerWindow();

    constructor(IRefundProtocol protocol_, ITillbackSeat seat_) {
        protocol = protocol_;
        seat = seat_;
    }

    function openTill(string calldata name, Policy calldata first) external returns (address till) {
        Text.check(name, 2, 40, false);
        till = address(new Till(msg.sender, protocol, seat));
        ownerOf[till] = msg.sender;
        nameOf[till] = name;
        tills.push(till);
        emit TillOpened(till, msg.sender, name);
        _publish(till, first);
    }

    /// Counts for later payments only. Each payment stays bound to the version that was live when it was made.
    function publish(address till, Policy calldata next) external {
        if (ownerOf[till] != msg.sender) revert OnlyShop();
        _publish(till, next);
    }

    function _publish(address till, Policy calldata p) private {
        Text.check(p.text, MIN_POLICY_CHARS, MAX_POLICY_CHARS, true);
        Text.checkHosts(p.hosts);
        if (p.lock < MIN_LOCK || p.lock > MAX_LOCK) revert BadLock();
        if (p.claimWindow < MIN_CLAIM_WINDOW || p.claimWindow + CLAIM_GAP > p.lock) revert BadClaimWindow();
        if (p.answerWindow < MIN_ANSWER || p.answerWindow > MAX_ANSWER) revert BadAnswerWindow();
        uint32 version = ++liveVersion[till];
        _policies[till][version] = p;
        _policies[till][version].since = uint64(block.timestamp);
        seat.setLock(till, p.lock);
        emit PolicyPublished(till, version, p.lock, p.refundByDefault);
    }

    function policy(address till, uint32 version) external view returns (Policy memory) {
        return _policies[till][version];
    }

    function tillCount() external view returns (uint256) {
        return tills.length;
    }
}
