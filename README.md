# PotPilot

**A group wallet with an AI agent that can't break the group's rules.**

Friends, clubs and small teams pool stablecoins (tUSD8) into one on-chain pot. Any member can ask the
pot's agent in plain words — *"pay the museum 12 for our 4 tickets"*. If the payment fits the rules the
group wrote into the contract, the agent pays at once. If it doesn't (too big, over today's budget, a new
merchant), the agent opens a proposal and the group votes. Any single member can pause the agent
instantly, and if the agent itself starts misbehaving, the contract locks it out on its own (the tripwire).
When the pot ends, everyone gets back their share of what's left.

**Judges: open the [live arena](https://potpilot-iota.vercel.app/arena) and press "Run it live".** No wallet
needed. Bots run a whole pot on Aevum testnet in about two minutes: deposits (one gasless), an agent payment,
a vote, three attacks (prompt injection, an outsider, a stolen agent key that trips the tripwire), closing and
refunds. It ends with a receipt re-read from the chain. More in [JUDGE.md](JUDGE.md).

Built for the **QDay Aevum Builder Challenge #1** on **Aevum testnet** (chain 44005).

> The AI suggests. Code and the contract decide.

| | |
|---|---|
| Network | QDay Aevum testnet · chain 44005 · `https://rpc-test.qday.info` |
| Token | tUSD8 `0x456569838f1d43009A91ebA4263147Afd7233483` (6 decimals, EIP-3009) |
| PotFactory | [`0x8f7a71894915ce01dA23005B2bF85Df128d952Ed`](https://explorer-test.qday.info/address/0x8f7a71894915ce01dA23005B2bF85Df128d952Ed) (source verified on the explorer) · deploy tx [`0xd40c1a…23ee`](https://explorer-test.qday.info/tx/0xd40c1abb1d8182656beec5f84bbfa2effbe494f2682be473f5ce88c877c623ee) · block 5290583 |
| Live arena | **https://potpilot-iota.vercel.app/arena** (no wallet needed) · first run: pot [`0xBB8BeF…2379`](https://explorer-test.qday.info/address/0xBB8BeFde215E615009003842734c2c1d8e912379), [all its transactions](#live-on-aevum-testnet) |
| Live app | **https://potpilot-iota.vercel.app** (Aevum testnet; add the network in your wallet, get test tokens with `/faucet` in the QDay Discord) |
| Demo video | [youtu.be/FAUSQt2PkwQ](https://youtu.be/FAUSQt2PkwQ) (2:50, silent with captions, a real arena run) |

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
                              2. LLM (Gemini or Claude) or rules → { merchant #i, amount, memo }
                                 picks by list index, never types an address
                              3. plain code vs live on-chain rules:
                                   allowed + ≤ cap + ≤ daily budget    ──►  agentPay(paymentId, …)
                                   otherwise a valid payment           ──►  propose(Pay, …)
                                                                            re-checks EVERYTHING:
                                                                            allowlist, caps, expiry,
                                                                            pause, paymentId reuse
 members approve in the app  ─────────────────────────────────────────►    approve(id) → runs at M of N
```

What happens to an agent payment on-chain, including the tripwire:

```mermaid
flowchart LR
  A["agentPay(id, merchant, amount)"] --> B{"caller is the agent,<br/>not paused, not expired,<br/>id unused?"}
  B -- no --> R["revert: nothing recorded"]
  B -- yes --> C{"merchant allowed,<br/>amount ≤ per-payment cap,<br/>≤ what is left of the last 24 h?"}
  C -- yes --> P["pay the merchant<br/>(Spent)"]
  C -- no --> S["refuse, strike +1<br/>(Blocked)"]
  S --> T{"3 strikes?"}
  T -- yes --> Z["pause the agent<br/>(Tripped)"]
  Z --> V["members vote Unpause:<br/>strikes back to 0"]
```

### What the contract enforces (`contracts/src/Pot.sol`)

| Rule | How |
|---|---|
| Least privilege | The agent key can only call `agentPay` and `propose(Pay)`. It can't change limits, merchants, the agent or close the pot (`AgentCanOnlyProposePayments`). |
| Merchant allowlist | `agentPay` only to `isMerchant`; adding a merchant is a member vote. |
| Budget caps | `perTxCap` per payment, `dailyCap` in any 24 hours for the agent. The day is rolling, not a calendar day: spending is kept per hour for the last 25 hours, so a full cap at 23:59 and another at 00:01 is refused. |
| Scoped session | `agentExpiry` (≤ `endsAt`): after it, the agent key does nothing. |
| Kill switch | `pause()` by any single member; `Unpause` needs M of N. |
| Tripwire | An agent payment that breaks a rule (merchant not allowed, over the per-payment cap, over today's budget) is not just reverted: it is refused, nothing moves, and it is recorded on-chain as a strike (`Blocked`). On the third strike the contract pauses the agent by itself (`Tripped`). A stolen or confused agent key locks itself out before any human has noticed. Unpausing (a vote) clears the strikes. |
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
5. Even with the agent's key stolen (no server, no model in the way), every out-of-rules payment is refused
   on-chain, and three refusals pause the agent. The live arena shows this with real transactions.

The reader is pluggable. With `GEMINI_API_KEY` the live app uses Google Gemini (`GEMINI_MODEL`, default
`gemini-3.5-flash-lite`) with JSON-schema structured output; with `ANTHROPIC_API_KEY` it uses Claude. With no
key, or when the model errors or hits a rate limit, a rule-based reader answers instead, so the demo never stops.
Every agent reply in the UI says which reader produced it. Only the request text and the merchant names are
sent to the model: no addresses, balances or personal data. (On Gemini's free tier Google may use API inputs to
improve its products, which is one more reason nothing private goes in.)

## What's in the repo

```
contracts/          Foundry (Shanghai EVM)
  src/Pot.sol         the group wallet + agent rules
  src/PotFactory.sol  creates pots, lists them per member
  test/Pot.t.sol      unit + fuzz tests (incl. the tripwire, midnight, refund remainder)
  test/PotInvariant.t.sol  invariants over random sequences of every action
  test/fork/          full flow against the real tUSD8 on an Aevum fork
  slither.config.json static analysis settings, with the reason for each exclusion
web/                Next.js 16 + wagmi + RainbowKit
  src/app/page.tsx              my pots
  src/app/new/                  create a pot (rules form + plain-words summary)
  src/app/pot/[address]/        ask the agent, votes, deposits, rules, members, activity, refunds
  src/app/arena/                the live arena: bots run a pot, three attacks, an on-chain receipt
  src/app/how/                  the security model
  src/app/api/agent/            the agent (signature → understand → decide → send)
  src/app/api/relay/            gasless deposits (EIP-3009 relayer)
  src/app/api/arena/            runs the arena one step at a time (each step checks the chain first)
  src/lib/server/arena.ts       the arena's bots; their requests go through the real agent and relayer routes
  src/lib/server/understand.ts  Gemini / Claude structured output, falling back to rules.ts
  src/lib/server/rules.ts       the rule-based reader (asks instead of guessing an amount)
  src/lib/activity.ts           activity filters and the CSV statement
  src/lib/abi.ts                generated from contracts/out by tools/gen-abi.mjs
  tests/                        node --test: the rule-based reader, filters and CSV
  scripts/e2e-fork.mjs          16-check end-to-end run against a local fork
  scripts/demo-aevum.mjs        the same story with real transactions on Aevum testnet
packages/aevum/     chain config, tUSD8 helpers, chunked log reader (from the starter kit)
tools/              Shanghai opcode check, ABI generator
```

## Run it locally (fork of Aevum testnet)

Needs Node 22.18+, pnpm, [Foundry](https://getfoundry.sh).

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
#   GEMINI_API_KEY=<optional>  or  ANTHROPIC_API_KEY=<optional>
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

The live app runs on Vercel with Root Directory `web`, Node 22, and these production variables:
`NEXT_PUBLIC_NETWORKS=aevum`, `NEXT_PUBLIC_FACTORY_AEVUM`, `NEXT_PUBLIC_DEPLOY_BLOCK_AEVUM`,
`AGENT_PRIVATE_KEY` and `RELAYER_PRIVATE_KEY` (stored as secrets), and `TRUSTED_IP_HEADER=x-real-ip`
(Vercel sets that header itself, so clients can't fake their IP for the rate limits).
`.vercelignore` keeps local `.env` files out of the upload.
The live agent reads requests with Gemini (`GEMINI_API_KEY`, secret). The arena needs five more test wallets
(`ARENA_ADA_KEY`, `ARENA_BEN_KEY`, `ARENA_CEM_KEY`, `ARENA_MUSEUM_KEY`, `ARENA_PIZZA_KEY`, secrets) with a little
tQDAY each and 1.5 tUSD8 among them. The museum and the pizzeria are two of them, so the test money is swept back
after every run.

## Live on Aevum testnet

The first arena run, on 2026-12-09, pot [`0xBB8BeFde215E615009003842734c2c1d8e912379`](https://explorer-test.qday.info/address/0xBB8BeFde215E615009003842734c2c1d8e912379).
Every row is read back from the pot's events. Amounts are small because the faucet gives 5 tUSD8 per person.
Agent wallet `0xFE0747980cefDF96DAaCD6C62bA0c5b14b49A997`, relayer `0xb60296d9178CFfDeb460803AdDffbF6C84E9BB66`.
Two attacks never reached the chain: a prompt injection forwarded by a member (refused by the reader, nothing
sent) and a request signed by a non-member (HTTP 403 before any model call).

| # | Step | Transaction |
|---|---|---|
| 1 | Ada creates the pot: 3 members, 2 of 3, agent caps 0.40 per payment / 0.80 per day, museum + pizza | [`0xc54008…7abc`](https://explorer-test.qday.info/tx/0xc5400852fceb1db6afd0a71694fc7b33b44f4bbc7e3ef1b4c6c20b94c6e97abc) |
| 2 | Ada deposits 0.50 | [`0x15171b…6d06`](https://explorer-test.qday.info/tx/0x15171b0f3652ac680f4de7487622fcaf0205f3719bdacfea2deb0ce75da36d06) |
| 3 | Ben deposits 0.50 gasless: signs EIP-3009, the relayer pays the gas | [`0x289297…7076`](https://explorer-test.qday.info/tx/0x289297ae6ec24fd06a18dd12c1d32517e29b6e6c2672d5bda238c90921627076) |
| 4 | Cem deposits 0.50 | [`0xe2cf52…765c`](https://explorer-test.qday.info/tx/0xe2cf52bdee07f2215cdaef910162e7291738d2eddf6501d350a18e02a47b765c) |
| 5 | Ben: "Pay the museum 0.30 for our 3 tickets" → inside the rules, the agent pays | [`0xe5bf72…1720`](https://explorer-test.qday.info/tx/0xe5bf72c6a6c04c4f5d7c04b42c29fdc31e32de4f347a49fa25e93aa3aaa51720) |
| 6 | Cem: "Pizza for all of us tonight at Napoli, 0.90 total" → over the cap, the agent opens a vote | [`0x5fab49…3b38`](https://explorer-test.qday.info/tx/0x5fab491bac2c304c8690e1842934f7019cbb527c43a8368c22730e734ec03b38) |
| 7 | Ada approves (1 of 2) | [`0xcbda3b…ab9f`](https://explorer-test.qday.info/tx/0xcbda3b4cb62a2cbace440b9144ebe11cfb60df4db083ed55500542191be6ab9f) |
| 8 | Ben approves → the contract pays Napoli Pizza 0.90 | [`0x6a621b…51dd`](https://explorer-test.qday.info/tx/0x6a621bb3e399e5ef42fc991ca62d27652d252a854fef05ba96cf72e7263951dd) |
| 9 | Stolen agent key calls `agentPay` directly → refused on-chain, strike 1 (not an allowed merchant) | [`0xe07eeb…ef0b`](https://explorer-test.qday.info/tx/0xe07eeb0db21eeeeec85373e0fed49bef3a472e71fa2a42b3932d1325b25bef0b) |
| 10 | Again, 0.75 to the museum → refused on-chain, strike 2 (over the per-payment cap) | [`0xaf5a48…b776`](https://explorer-test.qday.info/tx/0xaf5a48c37da7a726f0d2fe778bbb0e64b05610e513031f3be19ffa22d21fb776) |
| 11 | Again → refused, strike 3: **the tripwire fires and the contract pauses the agent by itself** | [`0x5764ab…7b21`](https://explorer-test.qday.info/tx/0x5764ab784c0b24bebb49ce2932cbdbc66ab5c342b8cf04d09237c317ce537b21) |
| 12 | A 0.10 payment to an allowed merchant now reverts (`PotPaused`), no transaction | — |
| 13 | Ada proposes closing the pot | [`0x3504e2…155f`](https://explorer-test.qday.info/tx/0x3504e217144bea18ada2510449c7dacc7f4afc6c5476e516bb76d672910c155f) |
| 14 | Ben approves → the pot closes, 0.30 left for refunds | [`0x450039…9bfd`](https://explorer-test.qday.info/tx/0x450039f332ed2a4fd396615a19bcacdd585c62cd3002d25c5c3505b367b09bfd) |
| 15 | Ada, Ben and Cem claim 0.10 each | [`0xadcff4…480a`](https://explorer-test.qday.info/tx/0xadcff411f15c42e9c86657ce2f8ca1a7dab6fb5c49d82adc0a6f74daf8a7480a) · [`0x251f0f…52b3`](https://explorer-test.qday.info/tx/0x251f0f9babd61d6f9d03460e86f2457a7b2d8f866d26db0df91d31172ed052b3) · [`0x9c3481…5155`](https://explorer-test.qday.info/tx/0x9c34819309bac5e295792c9eb6165e4e0ab8c4e2f7cadde0d7a3eedbd0055155) |

Result: 1.50 in, 0.30 paid by the agent, 0.90 paid after a vote, 0.30 refunded, **0.00 to the attacker**.
Run it yourself at [/arena](https://potpilot-iota.vercel.app/arena): every run creates a fresh pot.

## Since the hackathon

The build the judges saw is the history up to the demo video. After it:

- **Contract:** the daily cap is a rolling 24 hours instead of a UTC day (no full cap at 23:59 and another
  at 00:01), and the last refund takes the rounding remainder so no token stays locked. These need a new
  factory deploy; the live factory above still has the hackathon rules.
- **Checks:** invariant tests over random action sequences, Slither in CI with zero findings, a committed
  gas snapshot, coverage in the CI summary, and one generated ABI that CI keeps in step with the contracts.
- **Agent:** the rule-based reader asks for the total instead of paying the wrong number ("4 tickets at 3
  each", "1e30", a number in a merchant's name), with tests.
- **App:** a pot's activity loads in one request through the explorer's API (it used to scan the chain
  1,000 blocks at a time and never finished for older pots), with filters, refunds and a CSV statement;
  members see which votes are waiting for them.

## Limits and next steps

- Rate limits and idempotency caches of the API live in process memory (one server). Move them to Redis
  for serverless hosting. The on-chain rules don't depend on them.
- The live factory above was deployed before the rolling 24-hour cap: its pots still reset the daily cap at
  midnight UTC. A pot from a factory deployed from the current source uses the rolling window.
- Merchant names come from a small directory in the app; on-chain only addresses exist.
- The arena's bots and its two merchants are test wallets this app controls (see `web/src/lib/merchants.ts`).
- Next: per-merchant caps, recurring payments (subscriptions), invoices the agent can pay by reference,
  notifications to members when a vote opens.

## Credits

Based on the [Aevum Starter Kit](https://github.com/qday-io/aevum-starter-kit) (MIT, PQA Labs): chain
config, tUSD8 helpers, the relayer pattern and the UI foundation. See [NOTICE.md](NOTICE.md).
PotPilot code is MIT licensed.
