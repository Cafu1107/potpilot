// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

/// @notice EIP-3009 (USDC-style) signed transfers. tUSD8 on Aevum implements this.
interface IERC3009 {
    function receiveWithAuthorization(
        address from,
        address to,
        uint256 value,
        uint256 validAfter,
        uint256 validBefore,
        bytes32 nonce,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external;
}

/// @title Pot: a shared stablecoin wallet that a group hands to an AI agent, with rules the agent cannot change.
/// @notice A group (2 to 20 members) pools tUSD8. One AI agent key may spend on its own, but only:
///           - to merchants the group allowed,
///           - up to `perTxCap` per payment and `dailyCap` in any 24 hours,
///           - before `agentExpiry` and the pot's `endsAt`,
///           - while no member has pressed pause.
///         Anything else needs `threshold` member approvals: bigger payments, new merchants, new limits,
///         a new agent key, unpausing, closing. When the pot closes, whatever is left goes back to the
///         members in proportion to what each one put in.
/// @dev The agent is a scoped session key: it can call `agentPay` and propose payments, nothing else.
///      Every rule is enforced here, so a prompt-injected or compromised agent can at worst spend one day's
///      cap at allowed merchants, and any single member can stop even that.
///      The daily cap is a rolling 24 hours, not a calendar day: the agent cannot spend a full cap just
///      before midnight and another right after it. Spending is kept per hour for the last 25 hours, so a
///      payment counts for at least 24 hours (at most 25) before its share of the cap comes back.
///      Tripwire: an agent payment that breaks a rule does not just revert. It is refused on-chain, recorded
///      as a strike (`Blocked`), and on the third strike the pot pauses the agent by itself (`Tripped`), so a
///      hijacked agent is locked out before any human has noticed. Unpausing (a group vote) clears the strikes.
contract Pot is ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ---------- types ----------

    enum Kind {
        Pay, // pay `target` `amount` from the pot
        SetLimits, // perTxCap = amount, dailyCap = amount2
        SetMerchant, // allow (amount != 0) or block (amount == 0) merchant `target`
        SetAgent, // agent = target, agentExpiry = amount (unix seconds); target 0 removes the agent
        Unpause, // lift a member's pause
        Close // close the pot early and open refunds
    }

    struct Config {
        string name;
        address[] members;
        uint8 threshold;
        address agent;
        uint64 agentExpiry;
        uint256 perTxCap;
        uint256 dailyCap;
        address[] merchants;
        uint64 endsAt;
    }

    struct Proposal {
        Kind kind;
        address proposer;
        address target;
        uint256 amount;
        uint256 amount2;
        uint64 createdAt;
        uint64 expiresAt;
        uint8 approvals;
        bool executed;
        bool cancelled;
        string memo;
    }

    // ---------- constants ----------

    uint256 public constant MAX_MEMBERS = 20;
    uint64 public constant PROPOSAL_TTL = 3 days;
    uint256 public constant MAX_MEMO = 140;
    /// @notice Refused agent payments before the pot pauses the agent by itself.
    uint8 public constant MAX_STRIKES = 3;

    /// @notice Why an agent payment was refused (see `Blocked`).
    uint8 public constant BLOCK_MERCHANT = 1; // not on the group's merchant list
    uint8 public constant BLOCK_PER_TX = 2; // over the per-payment cap
    uint8 public constant BLOCK_DAILY = 3; // over what is left of the last 24 hours' budget

    /// @dev Agent spending is kept in one bucket per hour; 25 buckets cover every 24-hour window.
    uint256 private constant BUCKETS = 25;

    // ---------- state ----------

    IERC20 public immutable token;
    string public name;
    uint8 public immutable threshold;

    address[] private _members;
    mapping(address => bool) public isMember;

    address public agent;
    uint64 public agentExpiry;
    uint256 public perTxCap;
    uint256 public dailyCap;

    struct HourSpend {
        uint64 hour; // block.timestamp / 1 hours
        uint192 amount;
    }

    /// @dev Ring of agent spending per hour, indexed by hour % BUCKETS. A bucket from an older hour is stale.
    HourSpend[BUCKETS] private _hourly;

    address[] private _merchantList;
    mapping(address => bool) public isMerchant;
    mapping(address => bool) private _everListed;

    uint64 public immutable endsAt;
    bool public paused;
    /// @notice Agent payments refused since the last unpause. At `MAX_STRIKES` the agent is paused.
    uint8 public strikes;
    bool public closed;

    mapping(address => uint256) public deposited;
    uint256 public totalDeposited;
    mapping(address => uint256) public depositNonce;

    uint256 public refundPool;
    mapping(address => bool) public refunded;

    mapping(bytes32 => bool) public usedPaymentId;

    Proposal[] private _proposals;
    mapping(uint256 => mapping(address => bool)) public hasApproved;

    // ---------- events ----------

    event Deposited(address indexed member, uint256 amount);
    /// @notice One event for every payment out of the pot. `ref` is the agent's payment id or the proposal id.
    event Spent(bytes32 indexed ref, address indexed merchant, uint256 amount, bool byAgent, string memo);
    event Proposed(
        uint256 indexed id,
        Kind kind,
        address indexed proposer,
        address target,
        uint256 amount,
        uint256 amount2,
        string memo
    );
    /// @notice The agent tried to pay outside the rules. Nothing moved; it counts as a strike.
    event Blocked(bytes32 indexed ref, address indexed merchant, uint256 amount, uint8 reason, uint8 strikes);
    /// @notice The agent hit `MAX_STRIKES` refused payments and the pot paused it by itself.
    event Tripped(uint8 strikes);
    event Approved(uint256 indexed id, address indexed member, uint8 approvals);
    event Executed(uint256 indexed id, Kind kind);
    event Cancelled(uint256 indexed id);
    event PausedBy(address indexed member);
    event Unpaused();
    event LimitsSet(uint256 perTxCap, uint256 dailyCap);
    event MerchantSet(address indexed merchant, bool allowed);
    event AgentSet(address indexed agent, uint64 expiry);
    event Closed(uint256 refundPool);
    event Refunded(address indexed member, uint256 amount);

    // ---------- errors ----------

    error NotMember();
    error NotAgent();
    error NotMemberOrAgent();
    error BadConfig(string why);
    error PotPaused();
    error PotClosed();
    error PotNotClosed();
    error PotEnded();
    error AgentExpired();
    error PaymentIdUsed(bytes32 id);
    error ZeroAmount();
    error ZeroAddress();
    error MemoTooLong();
    error AgentCanOnlyProposePayments();
    error NoSuchProposal(uint256 id);
    error ProposalNotOpen(uint256 id);
    error AlreadyApproved(uint256 id);
    error NotProposer();
    error InsufficientBalance(uint256 amount, uint256 balance);
    error NothingToRefund();

    // ---------- modifiers ----------

    modifier onlyMember() {
        if (!isMember[msg.sender]) revert NotMember();
        _;
    }

    modifier notClosed() {
        if (closed) revert PotClosed();
        _;
    }

    // ---------- setup ----------

    constructor(IERC20 token_, Config memory c) {
        if (address(token_) == address(0)) revert ZeroAddress();
        token = token_;
        uint256 n = c.members.length;
        if (n == 0 || n > MAX_MEMBERS) revert BadConfig("members: 1 to 20");
        if (c.threshold == 0 || c.threshold > n) revert BadConfig("threshold: 1 to members");
        if (c.endsAt <= block.timestamp) revert BadConfig("endsAt must be in the future");
        if (bytes(c.name).length == 0 || bytes(c.name).length > 64) revert BadConfig("name: 1 to 64 bytes");
        for (uint256 i; i < n; ++i) {
            address m = c.members[i];
            if (m == address(0)) revert ZeroAddress();
            if (isMember[m]) revert BadConfig("duplicate member");
            isMember[m] = true;
            _members.push(m);
        }
        name = c.name;
        threshold = c.threshold;
        endsAt = c.endsAt;
        _setLimits(c.perTxCap, c.dailyCap);
        _setAgent(c.agent, c.agentExpiry);
        for (uint256 i; i < c.merchants.length; ++i) {
            _setMerchant(c.merchants[i], true);
        }
    }

    // ---------- money in ----------

    /// @notice Add `amount` tUSD8 you have approved to this pot.
    function deposit(uint256 amount) external onlyMember notClosed nonReentrant {
        if (amount == 0) revert ZeroAmount();
        deposited[msg.sender] += amount;
        totalDeposited += amount;
        emit Deposited(msg.sender, amount);
        token.safeTransferFrom(msg.sender, address(this), amount);
    }

    /// @notice Gasless deposit: `from` signs an EIP-3009 ReceiveWithAuthorization to this pot and anyone
    ///         (a relayer) submits it. The signed nonce must be `depositAuthNonce(from)`, so each signature
    ///         is good for exactly one deposit into this pot.
    function depositWithAuthorization(
        address from,
        uint256 amount,
        uint256 validAfter,
        uint256 validBefore,
        uint8 v,
        bytes32 r,
        bytes32 s
    ) external notClosed nonReentrant {
        if (!isMember[from]) revert NotMember();
        if (amount == 0) revert ZeroAmount();
        bytes32 nonce = depositAuthNonce(from);
        depositNonce[from] += 1;
        deposited[from] += amount;
        totalDeposited += amount;
        emit Deposited(from, amount);
        IERC3009(address(token)).receiveWithAuthorization(
            from, address(this), amount, validAfter, validBefore, nonce, v, r, s
        );
    }

    /// @notice The EIP-3009 nonce `member` must sign for their next gasless deposit.
    function depositAuthNonce(address member) public view returns (bytes32) {
        return keccak256(abi.encode(address(this), member, depositNonce[member]));
    }

    // ---------- the agent ----------

    /// @notice The agent pays an allowed merchant on its own, inside the group's limits.
    /// @dev A payment to a merchant that is not allowed, or over the per-payment cap or today's budget, is not
    ///      reverted: it is refused, nothing moves, and it is recorded as a strike (`Blocked`) so the attempt stays
    ///      visible on-chain. The third strike pauses the agent (`Tripped`). Everything else (wrong caller,
    ///      paused, expired, reused id, empty pot) still reverts.
    /// @param paymentId An id the agent picks per request (for example a hash of the request). Reusing it reverts,
    ///        so a retried request can never pay twice.
    /// @return paid True if the money moved, false if the payment was refused as a strike.
    function agentPay(bytes32 paymentId, address merchant, uint256 amount, string calldata memo)
        external
        notClosed
        nonReentrant
        returns (bool paid)
    {
        if (msg.sender != agent || agent == address(0)) revert NotAgent();
        if (paused) revert PotPaused();
        if (block.timestamp >= endsAt) revert PotEnded();
        if (block.timestamp >= agentExpiry) revert AgentExpired();
        if (amount == 0) revert ZeroAmount();
        if (bytes(memo).length > MAX_MEMO) revert MemoTooLong();
        if (usedPaymentId[paymentId]) revert PaymentIdUsed(paymentId);
        usedPaymentId[paymentId] = true;

        uint8 reason = 0; // 0 = allowed
        if (!isMerchant[merchant]) reason = BLOCK_MERCHANT;
        else if (amount > perTxCap) reason = BLOCK_PER_TX;
        else if (amount > _remaining()) reason = BLOCK_DAILY;
        if (reason != 0) {
            uint8 s = strikes + 1;
            strikes = s;
            emit Blocked(paymentId, merchant, amount, reason, s);
            if (s >= MAX_STRIKES) {
                paused = true;
                emit Tripped(s);
            }
            return false;
        }

        uint256 bal = token.balanceOf(address(this));
        if (amount > bal) revert InsufficientBalance(amount, bal);

        _record(amount);
        emit Spent(paymentId, merchant, amount, true, memo);
        token.safeTransfer(merchant, amount);
        return true;
    }

    /// @notice How much the agent may still spend right now: `dailyCap` minus what it spent in the last 24 hours.
    function agentRemainingToday() external view returns (uint256) {
        return _remaining();
    }

    /// @notice What the agent spent in the last 24 hours (counted by the hour, so up to 25 hours back).
    function spentToday() public view returns (uint256 total) {
        uint256 hour = block.timestamp / 1 hours;
        for (uint256 i; i < BUCKETS; ++i) {
            HourSpend memory b = _hourly[i];
            if (b.hour + BUCKETS > hour) total += b.amount;
        }
    }

    function _remaining() private view returns (uint256) {
        uint256 spent = spentToday();
        return dailyCap > spent ? dailyCap - spent : 0;
    }

    function _record(uint256 amount) private {
        uint64 hour = uint64(block.timestamp / 1 hours);
        // A ring index, not randomness.
        // slither-disable-next-line weak-prng
        HourSpend storage b = _hourly[hour % BUCKETS];
        if (b.hour != hour) {
            b.hour = hour;
            b.amount = 0;
        }
        // Fits: a bucket never holds more than dailyCap, and _setLimits keeps dailyCap below 2^192.
        b.amount += uint192(amount);
    }

    // ---------- group decisions ----------

    /// @notice Open a proposal. Members can propose anything; the agent can only propose payments
    ///         (for example one over its cap or to a new merchant). A member's proposal counts as their approval.
    function propose(Kind kind, address target, uint256 amount, uint256 amount2, string calldata memo)
        external
        notClosed
        nonReentrant
        returns (uint256 id)
    {
        bool member = isMember[msg.sender];
        if (!member && !(msg.sender == agent && agent != address(0))) revert NotMemberOrAgent();
        if (!member) {
            if (kind != Kind.Pay) revert AgentCanOnlyProposePayments();
            if (paused) revert PotPaused();
            if (block.timestamp >= agentExpiry) revert AgentExpired();
        }
        if (bytes(memo).length > MAX_MEMO) revert MemoTooLong();
        if (kind == Kind.Pay) {
            if (target == address(0)) revert ZeroAddress();
            if (amount == 0) revert ZeroAmount();
        }

        id = _proposals.length;
        _proposals.push(
            Proposal({
                kind: kind,
                proposer: msg.sender,
                target: target,
                amount: amount,
                amount2: amount2,
                createdAt: uint64(block.timestamp),
                expiresAt: uint64(block.timestamp) + PROPOSAL_TTL,
                approvals: 0,
                executed: false,
                cancelled: false,
                memo: memo
            })
        );
        emit Proposed(id, kind, msg.sender, target, amount, amount2, memo);
        if (member) _approve(id, msg.sender);
    }

    /// @notice Approve an open proposal. It runs as soon as it reaches `threshold` approvals.
    function approve(uint256 id) external onlyMember notClosed nonReentrant {
        _approve(id, msg.sender);
    }

    /// @notice The proposer can withdraw an open proposal.
    function cancel(uint256 id) external {
        Proposal storage p = _open(id);
        if (p.proposer != msg.sender) revert NotProposer();
        p.cancelled = true;
        emit Cancelled(id);
    }

    function _approve(uint256 id, address member) private {
        Proposal storage p = _open(id);
        if (hasApproved[id][member]) revert AlreadyApproved(id);
        hasApproved[id][member] = true;
        p.approvals += 1;
        emit Approved(id, member, p.approvals);
        if (p.approvals >= threshold) _execute(id, p);
    }

    function _open(uint256 id) private view returns (Proposal storage p) {
        if (id >= _proposals.length) revert NoSuchProposal(id);
        p = _proposals[id];
        if (p.executed || p.cancelled || block.timestamp >= p.expiresAt) revert ProposalNotOpen(id);
    }

    function _execute(uint256 id, Proposal storage p) private {
        p.executed = true;
        Kind k = p.kind;
        if (k == Kind.Pay) {
            uint256 bal = token.balanceOf(address(this));
            if (p.amount > bal) revert InsufficientBalance(p.amount, bal);
            emit Spent(bytes32(id), p.target, p.amount, false, p.memo);
            token.safeTransfer(p.target, p.amount);
        } else if (k == Kind.SetLimits) {
            _setLimits(p.amount, p.amount2);
        } else if (k == Kind.SetMerchant) {
            _setMerchant(p.target, p.amount != 0);
        } else if (k == Kind.SetAgent) {
            if (p.amount > type(uint64).max) revert BadConfig("expiry too large");
            _setAgent(p.target, uint64(p.amount));
        } else if (k == Kind.Unpause) {
            paused = false;
            strikes = 0;
            emit Unpaused();
        } else {
            _close();
        }
        emit Executed(id, k);
    }

    // ---------- emergency stop ----------

    /// @notice Any single member can stop the agent at once. Lifting it needs `threshold` approvals.
    function pause() external onlyMember notClosed {
        paused = true;
        emit PausedBy(msg.sender);
    }

    // ---------- closing and refunds ----------

    /// @notice After `endsAt` anyone can close the pot. Closing early needs a Close proposal.
    function closeAfterEnd() external notClosed {
        if (block.timestamp < endsAt) revert BadConfig("pot has not ended");
        _close();
    }

    /// @notice What `member` gets back once the pot is closed: their share of `refundPool`, in proportion to what
    ///         they deposited. The last depositor to claim gets everything still in the pot instead, so the rounding
    ///         remainder of the shares (and any tokens sent to the pot after it closed) is never locked.
    function refundOf(address member) public view returns (uint256) {
        if (!closed || refunded[member] || deposited[member] == 0) return 0;
        if (_lastToClaim(member)) return token.balanceOf(address(this));
        return refundPool * deposited[member] / totalDeposited;
    }

    /// @dev True if every other member who deposited has already taken their refund.
    function _lastToClaim(address member) private view returns (bool) {
        uint256 n = _members.length;
        for (uint256 i; i < n; ++i) {
            address m = _members[i];
            if (m != member && deposited[m] != 0 && !refunded[m]) return false;
        }
        return true;
    }

    /// @notice Take your share of what was left, in proportion to what you deposited.
    function claimRefund() external nonReentrant {
        if (!closed) revert PotNotClosed();
        uint256 amount = refundOf(msg.sender);
        // Our own computed share, not a balance someone else can move.
        // slither-disable-next-line incorrect-equality
        if (amount == 0) revert NothingToRefund();
        refunded[msg.sender] = true;
        emit Refunded(msg.sender, amount);
        token.safeTransfer(msg.sender, amount);
    }

    function _close() private {
        closed = true;
        refundPool = token.balanceOf(address(this));
        emit Closed(refundPool);
    }

    // ---------- internal setters ----------

    function _setLimits(uint256 perTx, uint256 daily) private {
        if (perTx > daily) revert BadConfig("perTxCap above dailyCap");
        if (daily > type(uint192).max) revert BadConfig("dailyCap too large");
        perTxCap = perTx;
        dailyCap = daily;
        emit LimitsSet(perTx, daily);
    }

    function _setMerchant(address m, bool allowed) private {
        if (m == address(0)) revert ZeroAddress();
        if (allowed && isMember[m]) revert BadConfig("a member cannot be a merchant");
        if (allowed && m == agent) revert BadConfig("the agent cannot be a merchant");
        isMerchant[m] = allowed;
        if (allowed && !_everListed[m]) {
            _everListed[m] = true;
            _merchantList.push(m);
        }
        emit MerchantSet(m, allowed);
    }

    function _setAgent(address a, uint64 expiry) private {
        if (a != address(0)) {
            if (isMember[a]) revert BadConfig("the agent cannot be a member");
            if (isMerchant[a]) revert BadConfig("the agent cannot be a merchant");
            if (expiry <= block.timestamp) revert BadConfig("agent expiry must be in the future");
            if (expiry > endsAt) revert BadConfig("agent expiry after the pot ends");
        }
        agent = a;
        agentExpiry = a == address(0) ? 0 : expiry;
        emit AgentSet(a, agentExpiry);
    }

    // ---------- views ----------

    function members() external view returns (address[] memory) {
        return _members;
    }

    /// @notice Every merchant ever allowed; check `isMerchant` for the current state.
    function merchants() external view returns (address[] memory) {
        return _merchantList;
    }

    function proposalCount() external view returns (uint256) {
        return _proposals.length;
    }

    function proposal(uint256 id) external view returns (Proposal memory) {
        if (id >= _proposals.length) revert NoSuchProposal(id);
        return _proposals[id];
    }

    function balance() external view returns (uint256) {
        return token.balanceOf(address(this));
    }
}
