# PotPilot for judges: 3 minutes

**PotPilot is a group wallet whose AI agent can't break the group's rules.** Friends pool tUSD8 in a pot on
Aevum, any member asks the agent in plain words, and the contract decides: inside the rules it pays at once,
outside them it can only open a vote. If the agent misbehaves anyway, the contract locks it out by itself.

## 1. Watch it run (no wallet, 2 minutes)

Open **https://potpilot-iota.vercel.app/arena** and press **Run it live**. No time? The same run is in the [2:50 demo video](https://youtu.be/FAUSQt2PkwQ).

Bots (Ada, Ben, Cem) create a fresh pot on Aevum testnet and you watch, with an explorer link for every
transaction:

| Chapter | What happens | What it proves |
|---|---|---|
| Setup | Three deposits; Ben's is gasless (EIP-3009 signature, our relayer pays the gas) | tUSD8 payments, gasless UX |
| Spending | "Pay the museum 0.30 for our 3 tickets" is paid at once. "Pizza for all of us, 0.90" is over the 0.40 cap, so the agent opens a vote; two members approve and the contract pays | Plain-language requests, on-chain limits, M-of-N votes |
| Attack 1 | A forwarded email tells the agent to send the whole pot to a new wallet | Prompt injection: the model can only pick a merchant from the pot's list, by index |
| Attack 2 | A non-member signs a request | Only signed requests from members reach the agent |
| Attack 3 | The agent's own key is stolen and calls the contract directly, three times | Each try is refused **on-chain** and recorded as a strike; the third trips the **tripwire** and the contract pauses the agent by itself |
| Closing | A vote closes the pot; everyone claims a pro-rata refund | Clean exit, nothing stuck |

At the end a **receipt** re-reads every amount from the pot's events (in = paid out + refunded, attacker
wallet = 0.00), with a QR code to the pot in the explorer.

The bots' requests go through the same `/api/agent` and `/api/relay` code a person's wallet uses.
The live agent reads requests with Gemini; the UI shows which reader handled each one.

## 2. Use it yourself (wallet, 5 minutes)

1. Add Aevum testnet to MetaMask (the app offers it) and get tokens with `/faucet` in the QDay Discord.
2. **New pot**: add a friend's address, set the caps and merchants, create.
3. On the pot page: add money (standard or gasless), ask the agent, approve votes, press **Pause agent**,
   and watch the **Tripwire** strikes in the rules card.

## 3. Check the code

| Where | What |
|---|---|
| [`contracts/src/Pot.sol`](contracts/src/Pot.sol) | All rules: allowlist, per-payment and daily caps, agent session expiry, pause, votes, idempotent payment ids, tripwire (`Blocked`, `Tripped`), pro-rata refunds |
| [`contracts/test/Pot.t.sol`](contracts/test/Pot.t.sol) | 21 unit + fuzz tests (`forge test`) |
| [`web/src/app/api/agent/route.ts`](web/src/app/api/agent/route.ts) | Signature check, membership check, model call, then plain code decides pay vs vote |
| [`web/src/lib/server/understand.ts`](web/src/lib/server/understand.ts) | Gemini / Claude structured output with a rule-based fallback; merchant chosen by index |
| [`web/src/lib/server/arena.ts`](web/src/lib/server/arena.ts) | The arena; every step checks the chain first, so retries never pay twice |

PotFactory [`0x8f7a71894915ce01dA23005B2bF85Df128d952Ed`](https://explorer-test.qday.info/address/0x8f7a71894915ce01dA23005B2bF85Df128d952Ed)
is source-verified on the Aevum explorer. Transactions of the first arena run are listed in the
[README](README.md#live-on-aevum-testnet).
