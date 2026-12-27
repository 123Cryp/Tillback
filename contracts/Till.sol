// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20, IRefundProtocol, ITillbackSeat} from "./Interfaces.sol";

/// Receives every payment of one shop inside Circle's RefundProtocol. The shop can take out payments that are released
/// and undisputed, and can refund payments that were never withdrawn. There is no other way out and no override.
contract Till {
    address public immutable shop;
    IRefundProtocol public immutable protocol;
    ITillbackSeat public immutable seat;
    IERC20 public immutable token;

    event Withdrawn(address indexed to, uint256 amount, uint256[] paymentIds);
    event Refunded(uint256 indexed paymentId);

    error OnlyShop();
    error NoReceiver();
    error PaymentDisputed(uint256 paymentId);
    error AlreadyWithdrawn(uint256 paymentId);
    error TransferFailed();

    constructor(address shop_, IRefundProtocol protocol_, ITillbackSeat seat_) {
        shop = shop_;
        protocol = protocol_;
        seat = seat_;
        token = IERC20(protocol_.fiatToken());
    }

    modifier onlyShop() {
        if (msg.sender != shop) revert OnlyShop();
        _;
    }

    /// The protocol itself refuses payments that are locked, refunded or not of this Till.
    function withdraw(uint256[] calldata paymentIds, address to) external onlyShop returns (uint256 amount) {
        if (to == address(0) || to == address(this) || to == address(protocol)) revert NoReceiver();
        for (uint256 i = 0; i < paymentIds.length; ++i) {
            if (!seat.releasable(paymentIds[i])) revert PaymentDisputed(paymentIds[i]);
        }
        protocol.withdraw(paymentIds);
        amount = token.balanceOf(address(this));
        if (!token.transfer(to, amount)) revert TransferFailed();
        emit Withdrawn(to, amount, paymentIds);
    }

    /// A payment that has left the protocol cannot be refunded from it: the money would come out of other payments.
    function refund(uint256 paymentId) external onlyShop {
        (,,,, uint256 withdrawn,) = protocol.payments(paymentId);
        if (withdrawn != 0) revert AlreadyWithdrawn(paymentId);
        seat.noteShopRefund(paymentId);
        protocol.refundByRecipient(paymentId);
        emit Refunded(paymentId);
    }
}
