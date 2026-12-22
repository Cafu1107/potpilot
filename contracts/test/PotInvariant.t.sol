// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Pot} from "../src/Pot.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";

/// @notice Drives a pot with random sequences of deposits, agent payments (inside and outside the rules),
///         group votes, pauses, time jumps, closing and refunds. It keeps its own books ("ghost" totals)
///         so the invariant test can compare them with what the pot says.
contract PotHandler is Test {
    Pot public immutable pot;
    MockUSD8 public immutable token;
    address public immutable agent;
    address[3] public members;
    address[3] public payees; // two allowed merchants and one stranger

    uint256 public ghostPaidOut; // every token that left the pot as a payment
    uint256 public ghostRefunded; // every token that left the pot as a refund
    uint256 public ghostRuleBreaks; // agent payments that went through although a rule said no
    uint256 public ghostPaidWhilePaused; // agent payments that went through while the pot was paused
    uint256 public ghostWindowBreaks; // agent payments that took the last 24 hours over the daily cap
    uint256 public calls;

    struct Payment {
        uint64 at;
        uint256 amount;
    }

    Payment[] internal _agentPayments;
    uint256 internal _nonce;

    constructor(Pot pot_, MockUSD8 token_, address agent_, address[3] memory members_, address[3] memory payees_) {
        pot = pot_;
        token = token_;
        agent = agent_;
        members = members_;
        payees = payees_;
    }

    function agentPaymentCount() external view returns (uint256) {
        return _agentPayments.length;
    }

    function agentPayment(uint256 i) external view returns (uint64 at, uint256 amount) {
        Payment memory p = _agentPayments[i];
        return (p.at, p.amount);
    }

    function _agentSpentInLast24Hours() internal view returns (uint256 total) {
        for (uint256 i = _agentPayments.length; i > 0; --i) {
            Payment memory p = _agentPayments[i - 1];
            if (p.at + 1 days <= block.timestamp) break;
            total += p.amount;
        }
    }

    // ---------- actions ----------

    function deposit(uint256 who, uint256 amount) external {
        calls++;
        amount = bound(amount, 1, 50e6);
        address m = members[who % 3];
        token.mint(m, amount);
        vm.startPrank(m);
        token.approve(address(pot), amount);
        try pot.deposit(amount) {} catch {}
        vm.stopPrank();
    }

    function agentPay(uint256 to, uint256 amount) external {
        calls++;
        address merchant = payees[to % 3];
        // Mostly small payments, sometimes far over every cap.
        amount = amount % 4 == 0 ? bound(amount, 1, 1_000e6) : bound(amount, 1, 12e6);
        bool wasPaused = pot.paused();
        bool allowed = pot.isMerchant(merchant);
        uint256 cap = pot.perTxCap();
        uint256 daily = pot.dailyCap();
        uint256 before = token.balanceOf(merchant);

        vm.prank(agent);
        try pot.agentPay(keccak256(abi.encode(_nonce++)), merchant, amount, "") returns (bool paid) {
            if (paid) {
                assertEq(token.balanceOf(merchant) - before, amount, "paid amount");
                ghostPaidOut += amount;
                _agentPayments.push(Payment(uint64(block.timestamp), amount));
                if (!allowed || amount > cap) ghostRuleBreaks++;
                if (wasPaused) ghostPaidWhilePaused++;
                if (_agentSpentInLast24Hours() > daily) ghostWindowBreaks++;
            }
        } catch {}
    }

    /// @notice A member proposes a payment to anyone and a second member approves it.
    function groupPay(uint256 who, uint256 to, uint256 amount) external {
        calls++;
        amount = bound(amount, 1, 40e6);
        address a = members[who % 3];
        address b = members[(who + 1) % 3];
        address payee = payees[to % 3];
        vm.prank(a);
        try pot.propose(Pot.Kind.Pay, payee, amount, 0, "") returns (uint256 id) {
            vm.prank(b);
            try pot.approve(id) {
                ghostPaidOut += amount;
            } catch {}
        } catch {}
    }

    function setLimits(uint256 who, uint256 perTx, uint256 daily) external {
        calls++;
        daily = bound(daily, 0, 40e6);
        perTx = bound(perTx, 0, daily);
        _vote(who, Pot.Kind.SetLimits, address(0), perTx, daily);
    }

    function setMerchant(uint256 who, uint256 which, bool allowed) external {
        calls++;
        _vote(who, Pot.Kind.SetMerchant, payees[which % 3], allowed ? 1 : 0, 0);
    }

    function pause(uint256 who) external {
        calls++;
        vm.prank(members[who % 3]);
        try pot.pause() {} catch {}
    }

    function unpause(uint256 who) external {
        calls++;
        _vote(who, Pot.Kind.Unpause, address(0), 0, 0);
    }

    function warp(uint256 secs) external {
        calls++;
        vm.warp(block.timestamp + bound(secs, 1, 9 hours));
    }

    /// @notice Close the pot by vote, but only now and then so most runs stay open long enough to be interesting.
    function close(uint256 who, uint256 dice) external {
        calls++;
        if (dice % 25 != 0) return;
        _vote(who, Pot.Kind.Close, address(0), 0, 0);
    }

    function claimRefund(uint256 who) external {
        calls++;
        address m = members[who % 3];
        uint256 owed = pot.refundOf(m);
        vm.prank(m);
        try pot.claimRefund() {
            ghostRefunded += owed;
        } catch {}
    }

    function _vote(uint256 who, Pot.Kind kind, address target, uint256 amount, uint256 amount2) internal {
        address a = members[who % 3];
        address b = members[(who + 1) % 3];
        vm.prank(a);
        try pot.propose(kind, target, amount, amount2, "") returns (uint256 id) {
            vm.prank(b);
            try pot.approve(id) {} catch {}
        } catch {}
    }
}

/// @notice Rules that must hold after any sequence of the handler's actions.
contract PotInvariantTest is Test {
    MockUSD8 token;
    Pot pot;
    PotHandler handler;
    address[3] members;

    function setUp() public {
        vm.warp(1_800_000_000);
        token = new MockUSD8();
        members = [makeAddr("alice"), makeAddr("bob"), makeAddr("cem")];
        address agent = makeAddr("agent");
        address[3] memory payees = [makeAddr("museum"), makeAddr("bus"), makeAddr("stranger")];

        address[] memory ms = new address[](3);
        for (uint256 i; i < 3; ++i) {
            ms[i] = members[i];
        }
        address[] memory merchants = new address[](2);
        merchants[0] = payees[0];
        merchants[1] = payees[1];
        pot = new Pot(
            IERC20(address(token)),
            Pot.Config({
                name: "Invariant pot",
                members: ms,
                threshold: 2,
                agent: agent,
                agentExpiry: uint64(block.timestamp + 360 days),
                perTxCap: 10e6,
                dailyCap: 25e6,
                merchants: merchants,
                endsAt: uint64(block.timestamp + 365 days)
            })
        );
        handler = new PotHandler(pot, token, agent, members, payees);
        targetContract(address(handler));
    }

    /// @notice Every token is accounted for: in = paid out + refunded + still in the pot.
    function invariant_booksBalance() public view {
        assertEq(
            pot.totalDeposited(),
            handler.ghostPaidOut() + handler.ghostRefunded() + token.balanceOf(address(pot)),
            "deposits = payments + refunds + balance"
        );
    }

    /// @notice The agent never paid a merchant the group had not allowed, or more than one payment's cap.
    function invariant_agentStaysInsideTheRules() public view {
        assertEq(handler.ghostRuleBreaks(), 0, "agent payment outside the rules");
    }

    /// @notice In no 24 hours, wherever they start (midnight or not), does the agent spend more than the daily cap.
    function invariant_dailyCapHoldsInAny24Hours() public view {
        assertEq(handler.ghostWindowBreaks(), 0, "agent spent over the daily cap within 24 hours");
    }

    /// @notice A paused pot lets the agent pay nothing at all.
    function invariant_pausedMeansNoAgentPayments() public view {
        assertEq(handler.ghostPaidWhilePaused(), 0, "agent paid while paused");
    }

    /// @notice Strikes never pass the limit, and reaching it always means the agent is paused.
    function invariant_tripwire() public view {
        uint8 s = pot.strikes();
        assertLe(s, pot.MAX_STRIKES(), "too many strikes");
        if (s >= pot.MAX_STRIKES()) assertTrue(pot.paused(), "tripped but not paused");
    }

    /// @notice After closing, what is still owed to members is never more than what the pot holds.
    function invariant_refundsAreCovered() public view {
        if (!pot.closed()) return;
        uint256 owed;
        for (uint256 i; i < 3; ++i) {
            owed += pot.refundOf(members[i]);
        }
        assertLe(owed, token.balanceOf(address(pot)), "refunds owed exceed the balance");
        assertLe(owed + handler.ghostRefunded(), pot.refundPool(), "refunds exceed the pool");
    }

    /// @notice Once every member who put money in has been refunded, the pot is empty: no dust is locked.
    function invariant_nothingLockedAfterAllRefunds() public view {
        if (!pot.closed()) return;
        for (uint256 i; i < 3; ++i) {
            if (pot.deposited(members[i]) != 0 && !pot.refunded(members[i])) return;
        }
        assertEq(token.balanceOf(address(pot)), 0, "tokens left after every refund");
    }
}
