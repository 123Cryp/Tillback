// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ICheckout, IERC20, IRefundProtocol, ITillFactory, Order, Policy} from "./Interfaces.sol";
import {Text} from "./Text.sol";

/// The arbiter of Circle's RefundProtocol, held by a contract instead of a person.
///
/// Of the arbiter's powers it uses two: setting the lock of a Till, and refunding a payment after its case was decided.
/// It has no function that calls the early withdrawal of the protocol, takes no fee and cannot be upgraded.
///
/// A ruling reaches this contract only through a Hyperlane message that its own multisig ISM has checked, sent by the
/// pinned outbox on GenLayer Chain on behalf of the pinned court.
contract TillbackSeat {
    enum Stage { None, Answering, Judging, AppealOpen, Replying, JudgingAppeal, RefundDue, Kept, Refunded, Expired }

    struct Case {
        uint64 openedAt;
        uint64 answerEnd;
        uint64 deadline;
        uint64 ruledAt;
        uint64 appealedAt;
        uint64 replyEnd;
        uint64 deadline2;
        uint64 ruledAt2;
        uint64 lateAt;
        uint96 bond;
        address appellant;
        uint8 verdict;
        uint8 verdict2;
        uint8 lateVerdict;
        bool answered;
        bool replied;
        bool conceded;
        bool bondSettled;
    }

    struct Statement {
        string text;
        string links;
    }

    uint8 public constant OWED = 1;
    uint8 public constant NOT_OWED = 2;
    uint8 public constant UNCLEAR = 3;
    uint256 public constant MIN_BOND = 100_000; // 0.10 USDC
    uint256 public constant MAX_BOND = 20_000_000; // 20 USDC
    uint256 public constant MAX_CLAUSE_CHARS = 300;
    uint256 public constant MAX_STATEMENT_CHARS = 1000;
    /// A refund that is owed but cannot be paid, for example to a blocked address, does not hold the shop forever.
    uint256 public constant REFUND_EXPIRY = 30 days;

    address public immutable deployer;
    address public immutable mailbox;
    address public immutable interchainSecurityModule;
    uint32 public immutable originDomain;
    bytes32 public immutable outbox;
    IERC20 public immutable token;
    uint64 public immutable rulingWindow;
    uint64 public immutable appealWindow;

    IRefundProtocol public protocol;
    ITillFactory public factory;
    ICheckout public checkout;
    address public court;

    mapping(uint256 => Case) private _cases;
    mapping(uint256 => string) private _clause;
    /// 0 claim, 1 answer, 2 appeal, 3 reply
    mapping(uint256 => mapping(uint256 => Statement)) private _statements;
    uint256[] private _all;
    mapping(address => uint256[]) private _byTill;

    /// Bonds, split by who they belong to. Forfeited bonds stay here for good, so nobody gains from causing a forfeit.
    uint256 public bondsHeld;
    uint256 public bondsReturnable;
    uint256 public bondsForfeited;
    mapping(address => uint256) public returnable;

    event Wired(address protocol, address factory, address checkout);
    event CourtSet(address court);
    event ClaimOpened(uint256 indexed paymentId, address indexed till, address indexed buyer);
    event Answered(uint256 indexed paymentId);
    event Appealed(uint256 indexed paymentId, address indexed by, uint256 bond);
    event Replied(uint256 indexed paymentId);
    event Ruled(uint256 indexed paymentId, uint256 round, uint256 verdict);
    event RulingNotApplied(uint256 indexed paymentId, uint256 round, uint256 verdict, string reason);
    event RefundPaid(uint256 indexed paymentId, address indexed refundTo, uint256 amount);
    event BondSettled(uint256 indexed paymentId, address indexed appellant, uint256 amount, bool returned);

    error NotAllowed();
    error AlreadySet();
    error BadConfig();
    error NotBuyer();
    error WrongOrder();
    error ClaimTooLate();
    error AlreadyClaimed();
    error AlreadyRefunded();
    error AlreadyWithdrawn();
    error ClauseNotInPolicy();
    error WrongStage(Stage stage);
    error BondNotPaid();
    error ProtocolStateChanged();
    error NothingToDo();
    error NoValue();

    constructor(
        address mailbox_,
        address ism_,
        uint32 originDomain_,
        address outbox_,
        address token_,
        uint64 rulingWindow_,
        uint64 appealWindow_
    ) {
        if (mailbox_.code.length == 0 || ism_.code.length == 0 || token_.code.length == 0) revert BadConfig();
        if (originDomain_ == 0 || outbox_ == address(0)) revert BadConfig();
        // Finalizing on GenLayer takes about half an hour, and the message still has to be carried over.
        if (rulingWindow_ < 2 hours || rulingWindow_ > 7 days) revert BadConfig();
        if (appealWindow_ < 30 minutes || appealWindow_ > 7 days) revert BadConfig();
        deployer = msg.sender;
        mailbox = mailbox_;
        interchainSecurityModule = ism_;
        originDomain = originDomain_;
        outbox = bytes32(uint256(uint160(outbox_)));
        token = IERC20(token_);
        rulingWindow = rulingWindow_;
        appealWindow = appealWindow_;
    }

    // ---------------------------------------------------------------- set once

    function wire(IRefundProtocol protocol_, ITillFactory factory_, ICheckout checkout_) external {
        if (msg.sender != deployer) revert NotAllowed();
        if (address(protocol) != address(0)) revert AlreadySet();
        if (protocol_.arbiter() != address(this) || protocol_.fiatToken() != address(token)) revert BadConfig();
        if (address(factory_).code.length == 0 || address(checkout_).code.length == 0) revert BadConfig();
        protocol = protocol_;
        factory = factory_;
        checkout = checkout_;
        emit Wired(address(protocol_), address(factory_), address(checkout_));
    }

    function setCourt(address court_) external {
        if (msg.sender != deployer) revert NotAllowed();
        if (court != address(0)) revert AlreadySet();
        if (court_ == address(0)) revert BadConfig();
        court = court_;
        emit CourtSet(court_);
    }

    function setLock(address till, uint256 lockSeconds) external {
        if (msg.sender != address(factory)) revert NotAllowed();
        protocol.setLockupSeconds(till, lockSeconds);
    }

    // ---------------------------------------------------------------- claim, answer, appeal, reply

    /// Everything a rule can decide is decided here, before any model is asked.
    function openClaim(
        uint256 paymentId,
        string calldata orderRef,
        string calldata clause,
        string calldata reason,
        string calldata links
    ) external {
        Order memory o = checkout.order(paymentId);
        if (o.buyer == address(0) || o.buyer != msg.sender) revert NotBuyer();
        if (keccak256(bytes(orderRef)) != keccak256(bytes(o.ref))) revert WrongOrder();
        if (_cases[paymentId].openedAt != 0) revert AlreadyClaimed();
        Policy memory p = factory.policy(o.till, o.version);
        if (block.timestamp >= uint256(o.paidAt) + p.claimWindow) revert ClaimTooLate();
        (, uint256 amount,,, uint256 withdrawn, bool refunded) = protocol.payments(paymentId);
        if (refunded) revert AlreadyRefunded();
        if (withdrawn != 0 || amount != o.amount) revert AlreadyWithdrawn();
        Text.check(clause, 8, MAX_CLAUSE_CHARS, true);
        if (!Text.contains(p.text, clause)) revert ClauseNotInPolicy();

        _case(paymentId, o, p);
        _clause[paymentId] = clause;
        _store(paymentId, 0, reason, links, p.hosts);
        emit ClaimOpened(paymentId, o.till, msg.sender);
    }

    function _case(uint256 paymentId, Order memory o, Policy memory p) private {
        Case storage c = _cases[paymentId];
        c.openedAt = uint64(block.timestamp);
        c.answerEnd = uint64(block.timestamp) + p.answerWindow;
        c.deadline = c.answerEnd + rulingWindow;
        _all.push(paymentId);
        _byTill[o.till].push(paymentId);
    }

    function answer(uint256 paymentId, string calldata text, string calldata links) external {
        Order memory o = checkout.order(paymentId);
        if (msg.sender != factory.ownerOf(o.till)) revert NotAllowed();
        Stage s = stage(paymentId);
        if (s != Stage.Answering) revert WrongStage(s);
        _cases[paymentId].answered = true;
        _store(paymentId, 1, text, links, factory.policy(o.till, o.version).hosts);
        emit Answered(paymentId);
    }

    /// The side that lost the first ruling may ask once more, with a bond. The bond comes back if the result changes,
    /// if the second ruling is unclear, or if none arrives in time.
    function appeal(uint256 paymentId, string calldata text, string calldata links) external {
        Stage s = stage(paymentId);
        if (s != Stage.AppealOpen) revert WrongStage(s);
        Order memory o = checkout.order(paymentId);
        Policy memory p = factory.policy(o.till, o.version);
        Case storage c = _cases[paymentId];
        address loser = _refunds(c.verdict, p) ? factory.ownerOf(o.till) : o.buyer;
        if (msg.sender != loser) revert NotAllowed();
        uint256 bond = bondFor(o.amount);
        c.appellant = msg.sender;
        c.bond = uint96(bond);
        c.appealedAt = uint64(block.timestamp);
        c.replyEnd = uint64(block.timestamp) + p.answerWindow;
        c.deadline2 = c.replyEnd + rulingWindow;
        _store(paymentId, 2, text, links, p.hosts);
        bondsHeld += bond;
        uint256 before = token.balanceOf(address(this));
        if (!token.transferFrom(msg.sender, address(this), bond)) revert BondNotPaid();
        if (token.balanceOf(address(this)) != before + bond) revert BondNotPaid();
        emit Appealed(paymentId, msg.sender, bond);
    }

    function reply(uint256 paymentId, string calldata text, string calldata links) external {
        Stage s = stage(paymentId);
        if (s != Stage.Replying) revert WrongStage(s);
        Order memory o = checkout.order(paymentId);
        Case storage c = _cases[paymentId];
        address shop = factory.ownerOf(o.till);
        if (msg.sender != (c.appellant == shop ? o.buyer : shop)) revert NotAllowed();
        c.replied = true;
        _store(paymentId, 3, text, links, factory.policy(o.till, o.version).hosts);
        emit Replied(paymentId);
    }

    function _store(uint256 id, uint256 slot, string calldata text, string calldata links, string memory hosts) private {
        Text.check(text, 1, MAX_STATEMENT_CHARS, true);
        Text.checkLinks(links, hosts);
        _statements[id][slot] = Statement(text, links);
    }

    // ---------------------------------------------------------------- the ruling

    function handle(uint32 origin, bytes32 sender, bytes calldata message) external payable {
        if (msg.sender != mailbox || origin != originDomain || sender != outbox) revert NotAllowed();
        if (msg.value != 0) revert NoValue();
        (uint8 version, address source,, uint32 originChain, bytes memory payload) =
            abi.decode(message, (uint8, address, uint64, uint32, bytes));
        if (version != 1 || court == address(0) || source != court || originChain != originDomain) revert NotAllowed();
        (uint256 id, uint256 round, uint256 verdict, uint256 facts) =
            abi.decode(payload, (uint256, uint256, uint256, uint256));

        // From here on a message is genuine. One that no longer fits is recorded and never blocks the route.
        Case storage c = _cases[id];
        if (c.openedAt == 0 || verdict < OWED || verdict > UNCLEAR || round < 1 || round > 2) {
            return _skip(id, round, verdict, "UNKNOWN_CASE");
        }
        if ((round == 1 ? c.verdict : c.verdict2) != 0) return _skip(id, round, verdict, "ALREADY_RULED");
        if (round == 2 && c.appealedAt == 0) return _skip(id, round, verdict, "NO_APPEAL");
        if (facts != uint256(digest(id, round))) return _skip(id, round, verdict, "OTHER_FACTS");
        if (roundOpen(id) != round) {
            // The published default has applied since the deadline. A late ruling is shown but moves no money.
            c.lateVerdict = uint8(verdict);
            c.lateAt = uint64(block.timestamp);
            return _skip(id, round, verdict, "ROUND_CLOSED");
        }
        if (round == 1) {
            c.verdict = uint8(verdict);
            c.ruledAt = uint64(block.timestamp);
        } else {
            c.verdict2 = uint8(verdict);
            c.ruledAt2 = uint64(block.timestamp);
        }
        emit Ruled(id, round, verdict);
    }

    function _skip(uint256 id, uint256 round, uint256 verdict, string memory reason) private {
        emit RulingNotApplied(id, round, verdict, reason);
    }

    // ---------------------------------------------------------------- money

    /// Anyone may trigger the refund. It goes to the refund address the buyer controls in the protocol.
    function execute(uint256 paymentId) external {
        Stage s = stage(paymentId);
        if (s != Stage.RefundDue) revert WrongStage(s);
        Order memory o = checkout.order(paymentId);
        (address to, uint256 amount,, address refundTo, uint256 withdrawn, bool refunded) = protocol.payments(paymentId);
        // With these checks the protocol never falls back on the arbiter's balance and never records a debt.
        if (to != o.till || amount != o.amount || withdrawn != 0 || refunded || protocol.balances(to) < amount) {
            revert ProtocolStateChanged();
        }
        uint256 before = token.balanceOf(address(protocol));
        protocol.refundByArbiter(paymentId);
        if (refundTo != address(protocol) && token.balanceOf(address(protocol)) + amount != before) {
            revert ProtocolStateChanged();
        }
        emit RefundPaid(paymentId, refundTo, amount);
    }

    /// Called by a Till right before the shop refunds on its own.
    function noteShopRefund(uint256 paymentId) external {
        (address to,,,,,) = protocol.payments(paymentId);
        if (msg.sender != to || factory.ownerOf(msg.sender) == address(0)) revert NotAllowed();
        Stage s = stage(paymentId);
        if (s >= Stage.Answering && s <= Stage.JudgingAppeal) _cases[paymentId].conceded = true;
    }

    function settleBond(uint256 paymentId) external {
        Case storage c = _cases[paymentId];
        if (c.appellant == address(0) || c.bondSettled) revert NothingToDo();
        Order memory o = checkout.order(paymentId);
        Policy memory p = factory.policy(o.till, o.version);
        bool back;
        if (c.conceded) {
            // The shop gave in while the appeal was open.
            back = c.appellant == o.buyer;
        } else {
            (bool settled,,) = _outcome(c, p);
            if (!settled) revert WrongStage(stage(paymentId));
            back = c.verdict2 == 0 || c.verdict2 == UNCLEAR || _refunds(c.verdict2, p) != _refunds(c.verdict, p);
        }
        c.bondSettled = true;
        uint256 bond = c.bond;
        bondsHeld -= bond;
        if (back) {
            bondsReturnable += bond;
            returnable[c.appellant] += bond;
        } else {
            bondsForfeited += bond;
        }
        emit BondSettled(paymentId, c.appellant, bond, back);
    }

    /// Pull payment, to any address the owner of the bond names, so a blocked receiver holds up nobody.
    function collect(address to) external {
        uint256 amount = returnable[msg.sender];
        if (amount == 0) revert NothingToDo();
        returnable[msg.sender] = 0;
        bondsReturnable -= amount;
        if (!token.transfer(to, amount)) revert BondNotPaid();
    }

    // ---------------------------------------------------------------- the state, computed from facts and the clock

    function _refunds(uint8 verdict, Policy memory p) private pure returns (bool) {
        return verdict == OWED || (verdict != NOT_OWED && p.refundByDefault);
    }

    /// Whether the case is decided, what follows, and since when. Every deadline is one strict switch.
    function _outcome(Case storage c, Policy memory p) private view returns (bool settled, bool refund, uint256 since) {
        if (c.verdict == 0) return (block.timestamp >= c.deadline, p.refundByDefault, c.deadline);
        if (c.appealedAt == 0) {
            uint256 end = uint256(c.ruledAt) + appealWindow;
            return (block.timestamp >= end, _refunds(c.verdict, p), end);
        }
        if (c.verdict2 != 0) return (true, _refunds(c.verdict2, p), c.ruledAt2);
        // Without a second ruling in time the first one stands.
        return (block.timestamp >= c.deadline2, _refunds(c.verdict, p), c.deadline2);
    }

    function stage(uint256 paymentId) public view returns (Stage) {
        Case storage c = _cases[paymentId];
        if (c.openedAt == 0) return Stage.None;
        (,,,,, bool refunded) = protocol.payments(paymentId);
        if (refunded) return Stage.Refunded;
        Order memory o = checkout.order(paymentId);
        (bool settled, bool refund, uint256 since) = _outcome(c, factory.policy(o.till, o.version));
        if (settled) {
            if (!refund) return Stage.Kept;
            return block.timestamp >= since + REFUND_EXPIRY ? Stage.Expired : Stage.RefundDue;
        }
        if (c.verdict == 0) return !c.answered && block.timestamp < c.answerEnd ? Stage.Answering : Stage.Judging;
        if (c.appealedAt == 0) return Stage.AppealOpen;
        return !c.replied && block.timestamp < c.replyEnd ? Stage.Replying : Stage.JudgingAppeal;
    }

    /// The round a ruling is accepted for right now, or 0.
    function roundOpen(uint256 paymentId) public view returns (uint256) {
        Stage s = stage(paymentId);
        return s == Stage.Judging ? 1 : s == Stage.JudgingAppeal ? 2 : 0;
    }

    /// Whether the shop may take this payment out, as far as disputes are concerned.
    function releasable(uint256 paymentId) external view returns (bool) {
        Stage s = stage(paymentId);
        return s == Stage.None || s == Stage.Kept || s == Stage.Expired || s == Stage.Refunded;
    }

    /// Binds a ruling to every fact it was made on. None of these can change once the round is open.
    function digest(uint256 paymentId, uint256 round) public view returns (bytes32) {
        Order memory o = checkout.order(paymentId);
        Case storage c = _cases[paymentId];
        bytes32 texts = keccak256(abi.encode(_clause[paymentId], _statements[paymentId][0], _statements[paymentId][1]));
        if (round == 2) {
            texts = keccak256(
                abi.encode(texts, c.verdict, c.appellant, _statements[paymentId][2], _statements[paymentId][3])
            );
        }
        return keccak256(
            abi.encode(block.chainid, address(this), paymentId, round, o, factory.policy(o.till, o.version), c.openedAt, texts)
        );
    }

    /// What a court needs to know, read by every validator at one fixed block.
    function brief(uint256 paymentId) external view returns (uint256[] memory n, string[] memory t) {
        Order memory o = checkout.order(paymentId);
        Policy memory p = factory.policy(o.till, o.version);
        Case storage c = _cases[paymentId];
        uint256 round = roundOpen(paymentId);
        n = new uint256[](16);
        n[0] = block.chainid;
        n[1] = block.timestamp;
        n[2] = round;
        n[3] = round == 0 ? 0 : uint256(digest(paymentId, round));
        n[4] = o.amount;
        n[5] = o.paidAt;
        n[6] = o.version;
        n[7] = p.lock;
        n[8] = p.claimWindow;
        n[9] = c.openedAt;
        n[10] = c.answered ? 1 : 0;
        n[11] = p.refundByDefault ? 1 : 0;
        n[12] = c.verdict;
        n[13] = c.appellant == address(0) ? 0 : c.appellant == o.buyer ? 1 : 2;
        n[14] = c.replied ? 1 : 0;
        n[15] = round == 2 ? c.deadline2 : c.deadline;
        t = new string[](13);
        t[0] = factory.nameOf(o.till);
        t[1] = p.text;
        t[2] = p.hosts;
        t[3] = o.ref;
        t[4] = _clause[paymentId];
        for (uint256 i = 0; i < 4; ++i) {
            t[5 + 2 * i] = _statements[paymentId][i].text;
            t[6 + 2 * i] = _statements[paymentId][i].links;
        }
    }

    // ---------------------------------------------------------------- views for the page and the keeper

    function bondFor(uint256 amount) public pure returns (uint256) {
        uint256 bond = amount / 10;
        return bond < MIN_BOND ? MIN_BOND : bond > MAX_BOND ? MAX_BOND : bond;
    }

    function getCase(uint256 paymentId)
        external
        view
        returns (Case memory c, Stage now_, string memory clause, Statement[4] memory statements)
    {
        c = _cases[paymentId];
        now_ = stage(paymentId);
        clause = _clause[paymentId];
        for (uint256 i = 0; i < 4; ++i) statements[i] = _statements[paymentId][i];
    }

    function caseCount(address till) external view returns (uint256 all, uint256 ofTill) {
        return (_all.length, _byTill[till].length);
    }

    /// Oldest first, for one Till or, with the zero address, for all.
    function caseIds(address till, uint256 offset, uint256 limit) external view returns (uint256[] memory out) {
        uint256[] storage list = till == address(0) ? _all : _byTill[till];
        uint256 left = list.length > offset ? list.length - offset : 0;
        out = new uint256[](left < limit ? left : limit);
        for (uint256 i = 0; i < out.length; ++i) out[i] = list[offset + i];
    }

    /// Every bond is in exactly one of three places, and the contract holds at least their sum.
    function accounting()
        external
        view
        returns (uint256 held, uint256 toReturn, uint256 forfeited, uint256 balance, bool balanced)
    {
        balance = token.balanceOf(address(this));
        return (
            bondsHeld,
            bondsReturnable,
            bondsForfeited,
            balance,
            balance >= bondsHeld + bondsReturnable + bondsForfeited
        );
    }
}
