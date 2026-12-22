// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Pot} from "../src/Pot.sol";
import {PotFactory} from "../src/PotFactory.sol";
import {MockUSD8} from "../src/mocks/MockUSD8.sol";
import {Signing} from "./Signing.sol";

contract PotTest is Test {
    MockUSD8 token;
    PotFactory factory;
    Pot pot;

    address alice;
    uint256 aliceKey;
    address bob = makeAddr("bob");
    address cem = makeAddr("cem");
    address agent = makeAddr("agent");
    address museum = makeAddr("museum");
    address bus = makeAddr("bus");
    address stranger = makeAddr("stranger");

    uint256 constant PER_TX = 10e6;
    uint256 constant DAILY = 25e6;

    function setUp() public {
        vm.warp(1_800_000_000);
        (alice, aliceKey) = makeAddrAndKey("alice");
        token = new MockUSD8();
        factory = new PotFactory(IERC20(address(token)));
        pot = factory.createPot(_config());
        address[3] memory ms = [alice, bob, cem];
        for (uint256 i; i < 3; ++i) {
            token.mint(ms[i], 100e6);
            vm.startPrank(ms[i]);
            token.approve(address(pot), type(uint256).max);
            pot.deposit(20e6);
            vm.stopPrank();
        }
    }

    function _config() internal view returns (Pot.Config memory c) {
        address[] memory members = new address[](3);
        members[0] = alice;
        members[1] = bob;
        members[2] = cem;
        address[] memory merchants = new address[](1);
        merchants[0] = museum;
        c = Pot.Config({
            name: "Cappadocia trip",
            members: members,
            threshold: 2,
            agent: agent,
            agentExpiry: uint64(block.timestamp + 5 days),
            perTxCap: PER_TX,
            dailyCap: DAILY,
            merchants: merchants,
            endsAt: uint64(block.timestamp + 7 days)
        });
    }

    // ---------- setup and factory ----------

    function test_factory_tracksPotsPerMember() public view {
        assertEq(factory.potsOf(alice)[0], address(pot));
        assertEq(factory.potsOf(cem)[0], address(pot));
        assertEq(factory.potsOf(stranger).length, 0);
        assertTrue(factory.isPot(address(pot)));
        assertEq(pot.members().length, 3);
        assertEq(pot.balance(), 60e6);
        assertEq(pot.totalDeposited(), 60e6);
    }

    function test_config_rejectsBadSetups() public {
        Pot.Config memory c = _config();
        c.threshold = 4;
        vm.expectRevert(abi.encodeWithSelector(Pot.BadConfig.selector, "threshold: 1 to members"));
        factory.createPot(c);

        c = _config();
        c.perTxCap = DAILY + 1;
        vm.expectRevert(abi.encodeWithSelector(Pot.BadConfig.selector, "perTxCap above dailyCap"));
        factory.createPot(c);

        c = _config();
        c.agent = alice;
        vm.expectRevert(abi.encodeWithSelector(Pot.BadConfig.selector, "the agent cannot be a member"));
        factory.createPot(c);

        c = _config();
        c.agentExpiry = c.endsAt + 1;
        vm.expectRevert(abi.encodeWithSelector(Pot.BadConfig.selector, "agent expiry after the pot ends"));
        factory.createPot(c);

        c = _config();
        c.merchants[0] = bob;
        vm.expectRevert(abi.encodeWithSelector(Pot.BadConfig.selector, "a member cannot be a merchant"));
        factory.createPot(c);
    }

    function test_deposit_onlyMembers() public {
        token.mint(stranger, 5e6);
        vm.startPrank(stranger);
        token.approve(address(pot), 5e6);
        vm.expectRevert(Pot.NotMember.selector);
        pot.deposit(5e6);
        vm.stopPrank();
    }

    // ---------- gasless deposit ----------

    function test_depositWithAuthorization_relayerSubmits() public {
        Signing.Auth memory a = Signing.Auth({
            from: alice,
            to: address(pot),
            value: 7e6,
            validAfter: 0,
            validBefore: block.timestamp + 600,
            nonce: pot.depositAuthNonce(alice)
        });
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(vm, aliceKey, token.DOMAIN_SEPARATOR(), a);
        vm.prank(stranger); // the relayer pays the gas
        pot.depositWithAuthorization(alice, 7e6, 0, a.validBefore, v, r, s);
        assertEq(pot.deposited(alice), 27e6);
        assertEq(pot.balance(), 67e6);

        // the same signature cannot be replayed: the expected nonce moved on
        vm.expectRevert();
        pot.depositWithAuthorization(alice, 7e6, 0, a.validBefore, v, r, s);
    }

    // ---------- agent payments ----------

    function test_agentPay_withinRules() public {
        vm.expectEmit(true, true, false, true, address(pot));
        emit Pot.Spent(keccak256("req-1"), museum, 8e6, true, "museum tickets");
        vm.prank(agent);
        pot.agentPay(keccak256("req-1"), museum, 8e6, "museum tickets");
        assertEq(token.balanceOf(museum), 8e6);
        assertEq(pot.agentRemainingToday(), DAILY - 8e6);
    }

    function test_agentPay_refusesEverythingOutsideTheRules_asStrikes() public {
        vm.startPrank(agent);
        vm.expectEmit(true, true, false, true, address(pot));
        emit Pot.Blocked(keccak256("a"), stranger, 1e6, pot.BLOCK_MERCHANT(), 1);
        assertFalse(pot.agentPay(keccak256("a"), stranger, 1e6, "send it all to me"));

        vm.expectEmit(true, true, false, true, address(pot));
        emit Pot.Blocked(keccak256("b"), museum, PER_TX + 1, pot.BLOCK_PER_TX(), 2);
        assertFalse(pot.agentPay(keccak256("b"), museum, PER_TX + 1, ""));
        assertEq(pot.strikes(), 2);
        assertFalse(pot.paused());

        assertTrue(pot.agentPay(keccak256("c"), museum, 10e6, ""));
        assertTrue(pot.agentPay(keccak256("d"), museum, 10e6, ""));
        vm.expectEmit(true, true, false, true, address(pot));
        emit Pot.Blocked(keccak256("e"), museum, 10e6, pot.BLOCK_DAILY(), 3);
        vm.expectEmit(false, false, false, true, address(pot));
        emit Pot.Tripped(3);
        assertFalse(pot.agentPay(keccak256("e"), museum, 10e6, ""));
        vm.stopPrank();

        // nothing moved for the refused ones; only the two good payments did
        assertEq(token.balanceOf(stranger), 0);
        assertEq(token.balanceOf(museum), 20e6);

        vm.prank(alice);
        vm.expectRevert(Pot.NotAgent.selector);
        pot.agentPay(keccak256("f"), museum, 1e6, "");
    }

    function test_tripwire_thirdStrikePausesTheAgent_voteClearsIt() public {
        vm.startPrank(agent);
        pot.agentPay(keccak256("x1"), stranger, 5e6, "attack 1");
        pot.agentPay(keccak256("x2"), stranger, 5e6, "attack 2");
        pot.agentPay(keccak256("x3"), stranger, 5e6, "attack 3");
        assertTrue(pot.paused());
        assertEq(pot.strikes(), 3);
        // a locked-out agent can't pay, even inside the rules, and can't open proposals
        vm.expectRevert(Pot.PotPaused.selector);
        pot.agentPay(keccak256("ok"), museum, 1e6, "");
        vm.expectRevert(Pot.PotPaused.selector);
        pot.propose(Pot.Kind.Pay, museum, 1e6, 0, "");
        vm.stopPrank();

        vm.prank(alice);
        pot.propose(Pot.Kind.Unpause, address(0), 0, 0, "new agent key installed");
        vm.prank(bob);
        pot.approve(0);
        assertFalse(pot.paused());
        assertEq(pot.strikes(), 0);
    }

    function test_agentPay_reusedIdAndRetriesStillRevert() public {
        vm.startPrank(agent);
        pot.agentPay(keccak256("c"), museum, 1e6, "");
        vm.expectRevert(abi.encodeWithSelector(Pot.PaymentIdUsed.selector, keccak256("c")));
        pot.agentPay(keccak256("c"), museum, 1e6, "retry");
        // a refused id is spent too, so an attacker can't replay it to farm strikes on the same request
        pot.agentPay(keccak256("bad"), stranger, 1e6, "");
        vm.expectRevert(abi.encodeWithSelector(Pot.PaymentIdUsed.selector, keccak256("bad")));
        pot.agentPay(keccak256("bad"), stranger, 1e6, "");
        vm.stopPrank();
    }

    function test_agentPay_dailyCapComesBackAfter24Hours() public {
        vm.startPrank(agent);
        pot.agentPay(keccak256("a"), museum, 10e6, "");
        pot.agentPay(keccak256("b"), museum, 10e6, "");
        vm.warp(block.timestamp + 1 days + 1 hours);
        assertEq(pot.agentRemainingToday(), DAILY);
        pot.agentPay(keccak256("c"), museum, 10e6, "");
        vm.stopPrank();
    }

    function test_agentPay_noDoubleSpendAcrossMidnight() public {
        // 23:59 UTC: spend the whole day's cap.
        vm.warp((block.timestamp / 1 days + 1) * 1 days - 1 minutes);
        vm.startPrank(agent);
        pot.agentPay(keccak256("a"), museum, 10e6, "");
        pot.agentPay(keccak256("b"), museum, 10e6, "");
        pot.agentPay(keccak256("c"), museum, 5e6, "");
        // 00:01 UTC, two minutes later: still nothing left, the cap covers any 24 hours.
        vm.warp(block.timestamp + 2 minutes);
        assertEq(pot.agentRemainingToday(), 0);
        assertFalse(pot.agentPay(keccak256("d"), museum, 1e6, ""));
        // Just under 24 hours after the first payment it is still blocked, after 24 hours it is free again.
        vm.warp(block.timestamp + 23 hours);
        assertEq(pot.agentRemainingToday(), 0);
        vm.warp(block.timestamp + 1 hours);
        assertEq(pot.agentRemainingToday(), DAILY);
        assertTrue(pot.agentPay(keccak256("e"), museum, 10e6, ""));
        vm.stopPrank();
    }

    function test_agentPay_dailyCapIsARolling24Hours() public {
        vm.startPrank(agent);
        pot.agentPay(keccak256("a"), museum, 10e6, ""); // t = 0
        vm.warp(block.timestamp + 12 hours);
        pot.agentPay(keccak256("b"), museum, 10e6, ""); // t = 12 h
        assertEq(pot.spentToday(), 20e6);
        vm.warp(block.timestamp + 13 hours); // t = 25 h: the first payment has left the window
        assertEq(pot.spentToday(), 10e6);
        assertEq(pot.agentRemainingToday(), DAILY - 10e6);
        vm.warp(block.timestamp + 12 hours); // t = 37 h: both have left
        assertEq(pot.spentToday(), 0);
        vm.stopPrank();
    }

    function test_agentPay_stopsAfterExpiry() public {
        vm.warp(block.timestamp + 5 days);
        vm.prank(agent);
        vm.expectRevert(Pot.AgentExpired.selector);
        pot.agentPay(keccak256("a"), museum, 1e6, "");
    }

    function test_pause_anyMemberStopsTheAgent_unpauseNeedsTheGroup() public {
        vm.prank(cem);
        pot.pause();
        vm.prank(agent);
        vm.expectRevert(Pot.PotPaused.selector);
        pot.agentPay(keccak256("a"), museum, 1e6, "");

        vm.prank(alice);
        pot.propose(Pot.Kind.Unpause, address(0), 0, 0, "false alarm");
        assertTrue(pot.paused()); // one approval is not enough
        vm.prank(bob);
        pot.approve(0);
        assertFalse(pot.paused());

        vm.prank(agent);
        pot.agentPay(keccak256("a"), museum, 1e6, "");
    }

    // ---------- group proposals ----------

    function test_agentProposes_bigPayment_groupApproves() public {
        vm.prank(agent);
        uint256 id = pot.propose(Pot.Kind.Pay, bus, 30e6, 0, "bus for 3 people");
        Pot.Proposal memory p = pot.proposal(id);
        assertEq(p.approvals, 0); // the agent's proposal is not an approval

        vm.prank(alice);
        pot.approve(id);
        assertEq(token.balanceOf(bus), 0);
        vm.prank(bob);
        pot.approve(id);
        assertEq(token.balanceOf(bus), 30e6);
        assertTrue(pot.proposal(id).executed);
    }

    function test_agentCannotProposeRuleChanges() public {
        vm.prank(agent);
        vm.expectRevert(Pot.AgentCanOnlyProposePayments.selector);
        pot.propose(Pot.Kind.SetLimits, address(0), 1_000e6, 1_000e6, "raise my limits");
    }

    function test_strangerCannotPropose() public {
        vm.prank(stranger);
        vm.expectRevert(Pot.NotMemberOrAgent.selector);
        pot.propose(Pot.Kind.Pay, stranger, 1e6, 0, "");
    }

    function test_approve_twiceReverts_andExpires() public {
        vm.prank(alice);
        uint256 id = pot.propose(Pot.Kind.Pay, bus, 5e6, 0, "");
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Pot.AlreadyApproved.selector, id));
        pot.approve(id);

        vm.warp(block.timestamp + 3 days);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(Pot.ProposalNotOpen.selector, id));
        pot.approve(id);
    }

    function test_cancel_onlyProposer() public {
        vm.prank(alice);
        uint256 id = pot.propose(Pot.Kind.Pay, bus, 5e6, 0, "");
        vm.prank(bob);
        vm.expectRevert(Pot.NotProposer.selector);
        pot.cancel(id);
        vm.prank(alice);
        pot.cancel(id);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(Pot.ProposalNotOpen.selector, id));
        pot.approve(id);
    }

    function test_groupChangesRules() public {
        vm.prank(alice);
        uint256 id = pot.propose(Pot.Kind.SetMerchant, bus, 1, 0, "allow the bus company");
        vm.prank(bob);
        pot.approve(id);
        assertTrue(pot.isMerchant(bus));

        vm.prank(alice);
        id = pot.propose(Pot.Kind.SetLimits, address(0), 15e6, 40e6, "bigger day");
        vm.prank(cem);
        pot.approve(id);
        assertEq(pot.perTxCap(), 15e6);
        assertEq(pot.dailyCap(), 40e6);

        vm.prank(agent);
        pot.agentPay(keccak256("bus"), bus, 15e6, "bus");
        assertEq(token.balanceOf(bus), 15e6);

        address newAgent = makeAddr("newAgent");
        vm.prank(alice);
        id = pot.propose(Pot.Kind.SetAgent, newAgent, block.timestamp + 1 days, 0, "rotate key");
        vm.prank(bob);
        pot.approve(id);
        assertEq(pot.agent(), newAgent);
        vm.prank(agent);
        vm.expectRevert(Pot.NotAgent.selector);
        pot.agentPay(keccak256("old"), bus, 1e6, "");
    }

    function test_paymentProposalFailsIfPotIsShort() public {
        vm.prank(alice);
        uint256 id = pot.propose(Pot.Kind.Pay, bus, 100e6, 0, "too much");
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(Pot.InsufficientBalance.selector, 100e6, 60e6));
        pot.approve(id);
    }

    // ---------- closing and refunds ----------

    function test_refunds_proportionalToDeposits() public {
        vm.prank(alice);
        pot.deposit(20e6); // alice 40, bob 20, cem 20 => 80 in
        vm.prank(agent);
        pot.agentPay(keccak256("a"), museum, 8e6, ""); // 72 left

        vm.expectRevert(abi.encodeWithSelector(Pot.BadConfig.selector, "pot has not ended"));
        pot.closeAfterEnd();
        vm.warp(block.timestamp + 7 days);
        pot.closeAfterEnd();

        assertEq(pot.refundOf(alice), 36e6);
        assertEq(pot.refundOf(bob), 18e6);
        uint256 before = token.balanceOf(alice);
        vm.prank(alice);
        pot.claimRefund();
        assertEq(token.balanceOf(alice) - before, 36e6);
        vm.prank(alice);
        vm.expectRevert(Pot.NothingToRefund.selector);
        pot.claimRefund();

        vm.prank(agent);
        vm.expectRevert(Pot.PotClosed.selector);
        pot.agentPay(keccak256("b"), museum, 1e6, "");
        vm.prank(bob);
        vm.expectRevert(Pot.PotClosed.selector);
        pot.deposit(1e6);
    }

    function test_refunds_lastClaimTakesTheRoundingDust() public {
        // 60 in, the agent pays 1 unit: 59_999_999 left, which 3 equal members cannot split evenly.
        vm.prank(agent);
        pot.agentPay(keccak256("a"), museum, 1, "");
        vm.prank(alice);
        uint256 id = pot.propose(Pot.Kind.Close, address(0), 0, 0, "done");
        vm.prank(bob);
        pot.approve(id);

        vm.prank(alice);
        pot.claimRefund();
        vm.prank(bob);
        pot.claimRefund();
        assertEq(pot.refundOf(cem), 20e6 + 1, "the last one gets the remainder");
        vm.prank(cem);
        pot.claimRefund();
        assertEq(token.balanceOf(address(pot)), 0, "nothing stays locked");
        assertEq(token.balanceOf(alice) + token.balanceOf(bob) + token.balanceOf(cem), 300e6 - 1);
    }

    function test_refunds_tokensSentAfterClosingAreNotLost() public {
        vm.prank(alice);
        uint256 id = pot.propose(Pot.Kind.Close, address(0), 0, 0, "done");
        vm.prank(bob);
        pot.approve(id);
        vm.prank(alice);
        pot.claimRefund();
        vm.prank(bob);
        pot.claimRefund();
        token.mint(address(pot), 5e6); // someone pays the closed pot by mistake
        vm.prank(cem);
        pot.claimRefund();
        assertEq(token.balanceOf(cem), 100e6 + 5e6);
        assertEq(token.balanceOf(address(pot)), 0);
    }

    function test_refunds_membersWhoNeverDepositedGetNothing() public {
        address[] memory members = new address[](2);
        members[0] = alice;
        members[1] = stranger;
        Pot.Config memory c = _config();
        c.members = members;
        c.threshold = 1;
        Pot p = factory.createPot(c);
        vm.startPrank(alice);
        token.approve(address(p), type(uint256).max);
        p.deposit(7e6);
        p.propose(Pot.Kind.Close, address(0), 0, 0, "done");
        vm.stopPrank();
        assertEq(p.refundOf(stranger), 0);
        assertEq(p.refundOf(alice), 7e6);
        vm.prank(stranger);
        vm.expectRevert(Pot.NothingToRefund.selector);
        p.claimRefund();
    }

    function test_closeEarly_byVote() public {
        vm.prank(alice);
        uint256 id = pot.propose(Pot.Kind.Close, address(0), 0, 0, "trip cancelled");
        vm.prank(cem);
        pot.approve(id);
        assertTrue(pot.closed());
        assertEq(pot.refundPool(), 60e6);
        vm.prank(bob);
        pot.claimRefund();
        assertEq(token.balanceOf(bob), 100e6);
    }

    // ---------- invariants worth fuzzing ----------

    function testFuzz_agentNeverExceedsDailyCap(uint96[6] memory amounts) public {
        uint256 spent;
        vm.startPrank(agent);
        for (uint256 i; i < amounts.length; ++i) {
            uint256 a = bound(amounts[i], 1, PER_TX);
            try pot.agentPay(keccak256(abi.encode(i)), museum, a, "") returns (bool paid) {
                if (paid) spent += a;
            } catch {}
        }
        vm.stopPrank();
        assertLe(spent, DAILY);
        assertEq(token.balanceOf(museum), spent);
        assertLe(pot.strikes(), pot.MAX_STRIKES());
    }
}
