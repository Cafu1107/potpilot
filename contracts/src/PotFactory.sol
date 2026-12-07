// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Pot} from "./Pot.sol";

/// @title PotFactory: creates pots for one token and remembers which pots each member is in.
contract PotFactory {
    IERC20 public immutable token;
    address[] private _pots;
    mapping(address => address[]) private _potsOf;
    mapping(address => bool) public isPot;

    event PotCreated(address indexed pot, address indexed creator, string name, address agent);

    constructor(IERC20 token_) {
        token = token_;
    }

    function createPot(Pot.Config calldata config) external returns (Pot pot) {
        pot = new Pot(token, config);
        _pots.push(address(pot));
        isPot[address(pot)] = true;
        for (uint256 i; i < config.members.length; ++i) {
            _potsOf[config.members[i]].push(address(pot));
        }
        emit PotCreated(address(pot), msg.sender, config.name, config.agent);
    }

    function potsOf(address member) external view returns (address[] memory) {
        return _potsOf[member];
    }

    function potCount() external view returns (uint256) {
        return _pots.length;
    }

    function allPots() external view returns (address[] memory) {
        return _pots;
    }
}
