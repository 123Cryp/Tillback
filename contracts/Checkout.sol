// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20, IRefundProtocol, ITillFactory, Order} from "./Interfaces.sol";
import {Text} from "./Text.sol";

/// Pays a Till through Circle's RefundProtocol and records what the protocol does not: the order reference and the
/// policy version the buyer agreed to. Holds no money between calls.
contract Checkout {
    uint256 public constant MIN_AMOUNT = 100_000; // 0.10 USDC
    uint256 public constant MAX_AMOUNT = 200_000_000; // 200 USDC

    IRefundProtocol public immutable protocol;
    ITillFactory public immutable factory;
    IERC20 public immutable token;

    mapping(uint256 => Order) private _orders;
    mapping(address => uint256[]) private _byTill;
    mapping(address => uint256[]) private _byBuyer;
    /// One payment per shop, buyer and order reference, so one order can never be claimed through two payments.
    mapping(bytes32 => uint256) private _paidPlusOne;

    event Paid(uint256 indexed paymentId, address indexed till, address indexed buyer, uint32 version, string ref);

    error UnknownTill();
    error PolicyChanged(uint32 live);
    error BadAmount();
    error OrderAlreadyPaid(uint256 paymentId);
    error PaymentNotRecorded();

    constructor(IRefundProtocol protocol_, ITillFactory factory_) {
        protocol = protocol_;
        factory = factory_;
        token = IERC20(protocol_.fiatToken());
    }

    function pay(address till, uint32 version, uint256 amount, string calldata ref) external returns (uint256 id) {
        uint32 live = factory.liveVersion(till);
        if (live == 0) revert UnknownTill();
        if (version != live) revert PolicyChanged(live);
        if (amount < MIN_AMOUNT || amount > MAX_AMOUNT) revert BadAmount();
        Text.check(ref, 1, 64, false);
        bytes32 key = keccak256(abi.encode(till, msg.sender, ref));
        if (_paidPlusOne[key] != 0) revert OrderAlreadyPaid(_paidPlusOne[key] - 1);

        // The protocol ignores what a transfer returns, so the balances are compared here.
        uint256 before = token.balanceOf(address(protocol));
        token.transferFrom(msg.sender, address(this), amount);
        token.approve(address(protocol), amount);
        id = protocol.nonce();
        protocol.pay(till, amount, msg.sender);
        (address to, uint256 paid, uint256 release, address refundTo,,) = protocol.payments(id);
        if (
            token.balanceOf(address(protocol)) != before + amount || to != till || paid != amount
                || refundTo != msg.sender || release != block.timestamp + factory.policy(till, version).lock
        ) revert PaymentNotRecorded();

        _paidPlusOne[key] = id + 1;
        _orders[id] = Order(msg.sender, till, version, uint64(block.timestamp), uint96(amount), ref);
        _byTill[till].push(id);
        _byBuyer[msg.sender].push(id);
        emit Paid(id, till, msg.sender, version, ref);
    }

    function order(uint256 paymentId) external view returns (Order memory) {
        return _orders[paymentId];
    }

    function countOf(address till, address buyer) external view returns (uint256 ofTill, uint256 ofBuyer) {
        return (_byTill[till].length, _byBuyer[buyer].length);
    }

    /// Newest first.
    function ordersOfTill(address till, uint256 offset, uint256 limit) external view returns (uint256[] memory) {
        return _page(_byTill[till], offset, limit);
    }

    /// Newest first.
    function ordersOfBuyer(address buyer, uint256 offset, uint256 limit) external view returns (uint256[] memory) {
        return _page(_byBuyer[buyer], offset, limit);
    }

    function _page(uint256[] storage all, uint256 offset, uint256 limit) private view returns (uint256[] memory out) {
        uint256 left = all.length > offset ? all.length - offset : 0;
        out = new uint256[](left < limit ? left : limit);
        for (uint256 i = 0; i < out.length; ++i) out[i] = all[all.length - 1 - offset - i];
    }
}
