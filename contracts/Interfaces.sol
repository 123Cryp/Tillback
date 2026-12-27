// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IERC20 {
    function balanceOf(address account) external view returns (uint256);
    function transfer(address to, uint256 amount) external returns (bool);
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
}

/// The parts of Circle's RefundProtocol that Tillback calls. The early withdrawal function is left out on purpose.
interface IRefundProtocol {
    function fiatToken() external view returns (address);
    function arbiter() external view returns (address);
    function nonce() external view returns (uint256);
    function lockupSeconds(address recipient) external view returns (uint256);
    function balances(address account) external view returns (uint256);
    function payments(uint256 id)
        external
        view
        returns (
            address to,
            uint256 amount,
            uint256 releaseTimestamp,
            address refundTo,
            uint256 withdrawnAmount,
            bool refunded
        );
    function pay(address to, uint256 amount, address refundTo) external;
    function withdraw(uint256[] calldata paymentIDs) external;
    function refundByRecipient(uint256 paymentID) external;
    function refundByArbiter(uint256 paymentID) external;
    function setLockupSeconds(address recipient, uint256 recipientLockupSeconds) external;
}

struct Policy {
    string text;
    string hosts;
    uint32 lock;
    uint32 claimWindow;
    uint32 answerWindow;
    bool refundByDefault;
    uint64 since;
}

struct Order {
    address buyer;
    address till;
    uint32 version;
    uint64 paidAt;
    uint96 amount;
    string ref;
}

interface ITillFactory {
    function ownerOf(address till) external view returns (address);
    function nameOf(address till) external view returns (string memory);
    function liveVersion(address till) external view returns (uint32);
    function policy(address till, uint32 version) external view returns (Policy memory);
}

interface ICheckout {
    function order(uint256 paymentId) external view returns (Order memory);
}

interface ITillbackSeat {
    function setLock(address till, uint256 lockSeconds) external;
    function releasable(uint256 paymentId) external view returns (bool);
    function noteShopRefund(uint256 paymentId) external;
}
