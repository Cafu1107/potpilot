// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Pot} from "../../src/Pot.sol";
import {PotFactory} from "../../src/PotFactory.sol";
import {Signing} from "../Signing.sol";

interface ITUSD8 is IERC20 {
    function DOMAIN_SEPARATOR() external view returns (bytes32);
    function authorizationState(address, bytes32) external view returns (bool);
}

/// @notice Runs PotPilot against the REAL tUSD8 on a local fork of Aevum testnet. No funds needed:
///         `deal` writes balances into the fork only.
///         Run with: forge test --match-path 'test/fork/*' --fork-url aevum
contract AevumForkTest is Test {
    ITUSD8 constant TUSD8 = ITUSD8(0x456569838f1d43009A91ebA4263147Afd7233483);

    address alice;
    uint256 aliceKey;
    address bob = makeAddr("bob");
    address agent = makeAddr("agent");
    address museum = makeAddr("museum");
    address bus = makeAddr("bus");

    function _depositGasless(Pot pot, uint256 amount) internal {
        uint256 deadline = block.timestamp + 1 hours;
        bytes32 nonce = pot.depositAuthNonce(alice);
        (uint8 v, bytes32 r, bytes32 s) = Signing.signReceive(
            vm,
            aliceKey,
            TUSD8.DOMAIN_SEPARATOR(),
            Signing.Auth({from: alice, to: address(pot), value: amount, validAfter: 0, validBefore: deadline, nonce: nonce})
        );
        vm.prank(makeAddr("relayer"));
        pot.depositWithAuthorization(alice, amount, 0, deadline, v, r, s);
        assertTrue(TUSD8.authorizationState(alice, nonce));
    }

    function test_realTusd8_fullTrip() public {
        assertEq(block.chainid, 44005, "run with --fork-url aevum");
        (alice, aliceKey) = makeAddrAndKey("alice");

        PotFactory factory = new PotFactory(TUSD8);
        address[] memory members = new address[](2);
        members[0] = alice;
        members[1] = bob;
        address[] memory merchants = new address[](1);
        merchants[0] = museum;
        Pot pot = factory.createPot(
            Pot.Config({
                name: "Fork trip",
                members: members,
                threshold: 2,
                agent: agent,
                agentExpiry: uint64(block.timestamp + 1 days),
                perTxCap: 5e6,
                dailyCap: 8e6,
                merchants: merchants,
                endsAt: uint64(block.timestamp + 2 days)
            })
        );
        deal(address(TUSD8), alice, 20e6);
        deal(address(TUSD8), bob, 20e6);

        // alice deposits gaslessly (a relayer submits her EIP-3009 signature to the real tUSD8)
        _depositGasless(pot, 10e6);

        // bob deposits the normal way
        vm.startPrank(bob);
        TUSD8.approve(address(pot), 10e6);
        pot.deposit(10e6);
        vm.stopPrank();

        // the agent pays inside the rules, then needs the group for a bigger payment
        vm.prank(agent);
        pot.agentPay(keccak256("tickets"), museum, 4e6, "museum tickets");
        vm.prank(agent);
        uint256 id = pot.propose(Pot.Kind.Pay, bus, 12e6, 0, "bus");
        vm.prank(alice);
        pot.approve(id);
        vm.prank(bob);
        pot.approve(id);

        assertEq(TUSD8.balanceOf(museum), 4e6);
        assertEq(TUSD8.balanceOf(bus), 12e6);

        // close early by vote and refund the 4 left, half each
        vm.prank(alice);
        id = pot.propose(Pot.Kind.Close, address(0), 0, 0, "home");
        vm.prank(bob);
        pot.approve(id);
        vm.prank(bob);
        pot.claimRefund();
        assertEq(TUSD8.balanceOf(bob), 12e6);
    }
}
