# PotPilot

**A group wallet with an AI agent that can't break the group's rules.**

Friends, clubs and small teams pool stablecoins (tUSD8) into one on-chain pot. Any member can ask the
pot's agent in plain words — *"pay the museum 12 for our 4 tickets"*. If the payment fits the rules the
group wrote into the contract, the agent pays at once. If it doesn't (too big, over today's budget, a new
merchant), the agent opens a proposal and the group votes. Any single member can pause the agent
instantly. When the pot ends, everyone gets back their share of what's left.

Built for the **QDay Aevum Builder Challenge #1** on **Aevum testnet** (chain 44005).

> The AI suggests. Code and the contract decide.

| | |
|---|---|
| Network | QDay Aevum testnet · chain 44005 · `https://rpc-test.qday.info` |
| Token | tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals, EIP-3009) |
| PotFactory | _TBD after the testnet deploy_ |
| Demo pot | _TBD_ |
| Live app | _TBD_ |
| Demo video | _TBD_ |

## Why

Group money is awkward: one person pays and chases the others, or everyone trusts one card. An "AI
wallet" makes it worse if the AI can be talked into spending. PotPilot splits the jobs:

- **The group** writes the rules once: members, approvals needed (M of N), allowed merchants, a cap per
  payment, a daily agent budget, an agent session expiry and an end date.
- **The agent** handles the boring part: it turns requests into payments, instantly when they're inside the
  rules and as a vote when they aren't.
- **The contract** enforces every rule, so a bug, a leaked key or a prompt injection can't spend more than
  the group allowed.

Use cases: a class trip, a sports club's kit budget, a flat's shared bills, a hackathon team's hosting
budget, an event organizer paying a fixed set of vendors.

## How it works

```
 member wallet                 Next.js server (/api/agent)                    Pot contract (Aevum)
 ─────────────                 ───────────────────────────                    ────────────────────
 signs "Pay the museum   ──►  1. signature valid? signer is a member?
 12 for 4 tickets"              pot made by our factory? agent = us?
 (EIP-191, no gas)              fresh (≤5 min)? rate limits ok?
                              2. Claude (or rules) → { merchant #i, amount, memo }
                                 picks by list index, never types an address
                              3. plain code vs live on-chain rules:
                                   allowed + ≤ cap + ≤ today's budget  ──►  agentPay(paymentId, …)
                                   otherwise a valid payment           ──►  propose(Pay, …)
                                                                            re-checks EVERYTHING:
                                                                            allowlist, caps, expiry,
                                                                            pause, paymentId reuse
 members approve in the app  ─────────────────────────────────────────►    approve(id) → runs at M of N
```

### What the contract enforces (`contracts/src/Pot.sol`)

| Rule | How |
|---|---|
| Least privilege | The agent key can only call `agentPay` and `propose(Pay)`. It can't change limits, merchants, the agent or close the pot (`AgentCanOnlyProposePayments`). |
| Merchant allowlist | `agentPay` only to `isMerchant`; adding a merchant is a member vote. |
| Budget caps | `perTxCap` per payment, `dailyCap` per UTC day for the agent. |
| Scoped session | `agentExpiry` (≤ `endsAt`): after it, the agent key does nothing. |
| Kill switch | `pause()` by any single member; `Unpause` needs M of N. |
| Idempotency | `paymentId` (hash of the signed request + signer) can be used once: retries never double-pay. |
| Governance | Proposals with M-of-N approvals, 3-day expiry; proposer can cancel. |
| Audit trail | Every money move emits `Spent(ref, merchant, amount, byAgent, memo)` or `Deposited`. |
| Exit | `closeAfterEnd()` after the end date, or a Close vote; `claimRefund()` pays pro rata to deposits. |
| Gasless deposits | `depositWithAuthorization` (EIP-3009 `receiveWithAuthorization`, nonce bound to the pot + member). |

### Prompt-injection defense, in layers

1. Only signed requests from members of a pot made by our factory reach the model.
2. The model chooses a merchant **by index** from a list the server builds; it cannot invent an address.
   Requests containing raw addresses or asking for rule changes are answered with "the group must vote".
3. The server re-validates the model's output (amount parses, ≤ balance, memo sanitized to 140 bytes)
   and decides pay-vs-propose with plain code.
4. The contract checks everything again. Worst case of a fooled model: a proposal the group can ignore.

Without `ANTHROPIC_API_KEY` a rule-based reader is used, so the app works with no AI key at all.

## What's in the repo

```
contracts/          Foundry (Shanghai EVM)
  src/Pot.sol         the group wallet + agent rules
  src/PotFactory.sol  creates pots, lists them per member
  test/Pot.t.sol      19 unit + fuzz tests
  test/fork/          full flow against the real tUSD8 on an Aevum fork
web/                Next.js 16 + wagmi + RainbowKit
  src/app/page.tsx              my pots
  src/app/new/                  create a pot (rules form + plain-words summary)
  src/app/pot/[address]/        ask the agent, votes, deposits, rules, members, activity, refunds
  src/app/how/                  the security model
  src/app/api/agent/            the agent (signature → understand → decide → send)
  src/app/api/relay/            gasless deposits (EIP-3009 relayer)
  src/lib/server/understand.ts  Claude structured output + rule-based fallback
  scripts/e2e-fork.mjs          16-check end-to-end run against a local fork
packages/aevum/     chain config, tUSD8 helpers, chunked log reader (from the starter kit)
```

## Run it locally (fork of Aevum testnet)

Needs Node 20+, pnpm, [Foundry](https://getfoundry.sh).

```bash
pnpm install
cd contracts && forge test && cd ..

# 1. local copy of Aevum testnet (real tUSD8) on :8555
anvil --fork-url https://rpc-test.qday.info --hardfork shanghai --chain-id 440050 --port 8555

# 2. deploy the factory from a throwaway impersonated address
D=$(cast to-check-sum-address 0x$(openssl rand -hex 20))
cast rpc anvil_setBalance $D 0x8ac7230489e80000 --rpc-url http://127.0.0.1:8555
cast rpc anvil_impersonateAccount $D --rpc-url http://127.0.0.1:8555
cd contracts && forge script script/Deploy.s.sol --rpc-url http://127.0.0.1:8555 --broadcast --unlocked --sender $D && cd ..

# 3. web/.env.local  (anvil's public keys are accepted ONLY on local chains)
#   NEXT_PUBLIC_NETWORKS=fork
#   NEXT_PUBLIC_FACTORY_FORK=<PotFactory address>
#   AGENT_PRIVATE_KEY=<anvil key 8>     RELAYER_PRIVATE_KEY=<anvil key 9>
#   ANTHROPIC_API_KEY=<optional>
pnpm dev

# 4. the scripted demo: 3 members, deposits (one gasless), agent payments, a vote,
#    an injection attempt, the daily cap, pause, a non-member
cd web && node scripts/e2e-fork.mjs
```

## Deploy to Aevum testnet

```bash
cast wallet import potpilot-deployer --interactive      # a fresh TEST wallet with tQDAY
cd contracts && forge script script/Deploy.s.sol --rpc-url https://rpc-test.qday.info --broadcast --legacy --account potpilot-deployer
```

Then set `NEXT_PUBLIC_FACTORY_AEVUM`, `NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM`, `AGENT_PRIVATE_KEY` and
`RELAYER_PRIVATE_KEY` (fresh test wallets with a little tQDAY each; never anvil keys) and deploy `web/`
to any Node host. Test tokens: `/faucet` in the QDay Discord (1 tQDAY + 5 tUSD8).

## Limits and next steps

- Rate limits and idempotency caches of the API live in process memory (one server). Move them to Redis
  for serverless hosting. The on-chain rules don't depend on them.
- Merchant names come from a small directory in the app; on-chain only addresses exist.
- Next: per-merchant caps, recurring payments (subscriptions), invoices the agent can pay by reference,
  notifications to members when a vote opens.

## Credits

Based on the [Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit) (MIT, PQA Labs): chain
config, tUSD8 helpers, the relayer pattern and the UI foundation. See [NOTICE.md](NOTICE.md).
PotPilot code is MIT licensed.
