import "server-only";
import {
  BaseError,
  createPublicClient,
  createWalletClient,
  decodeEventLog,
  erc20Abi,
  formatUnits,
  http,
  isHex,
  keccak256,
  toHex,
  type Address,
  type Hash,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { generatePrivateKey, nonceManager, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { authorizationWindow, checkoutTypedData } from "@aevum-kit/aevum";
import { potAbi, potFactoryAbi } from "@/lib/abi";
import { agentRequestMessage } from "@/lib/agentMessage";
import { ARENA, ATTACKER_WALLET, STEPS, type ArenaStart, type Outcome, type StepId, type StepResult, type TxRef } from "@/lib/arena";
import { defaultNetwork } from "@/lib/env";
import { explain } from "@/lib/errors";
import { directory } from "@/lib/merchants";
import { accountFromEnv, usableOn } from "@/lib/server/rails";
import { POST as agentRoute } from "@/app/api/agent/route";
import { POST as relayRoute } from "@/app/api/relay/route";

/**
 * Runs the arena on the default network (Aevum testnet). The page calls one step at a time, so each
 * request stays short. Every step first looks at the chain and skips itself if it already happened,
 * so a reload, a second viewer or a retry never pays twice. The member requests go through the real
 * /api/agent and /api/relay code, signed by the bots exactly like a person's wallet would sign them.
 */

type Bot = "ADA" | "BEN" | "CEM" | "MUSEUM" | "PIZZA";
const bots = new Map<Bot, PrivateKeyAccount | null>();
function bot(name: Bot): PrivateKeyAccount | undefined {
  if (!bots.has(name)) {
    const raw = process.env[`ARENA_${name}_KEY`]?.trim();
    const key = (raw?.startsWith("0x") ? raw : `0x${raw ?? ""}`) as Hex;
    bots.set(name, raw && isHex(key) && key.length === 66 ? privateKeyToAccount(key, { nonceManager }) : null);
  }
  return bots.get(name) ?? undefined;
}

const net = defaultNetwork;
const transport = http();
const client = createPublicClient({ chain: net.chain, transport });
const walletOf = (account: PrivateKeyAccount) => createWalletClient({ account, chain: net.chain, transport });

const museum = directory.find((d) => d.name === "City Museum")!.address;
const pizza = directory.find((d) => d.name === "Napoli Pizza")!.address;

export class ArenaError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

export function arenaSetup() {
  const ada = bot("ADA"), ben = bot("BEN"), cem = bot("CEM"), m = bot("MUSEUM"), p = bot("PIZZA");
  const agent = usableOn(accountFromEnv("AGENT_PRIVATE_KEY"), net);
  const relayer = usableOn(accountFromEnv("RELAYER_PRIVATE_KEY"), net);
  const ready = Boolean(ada && ben && cem && m && p && agent && relayer && net.factory && net.hasExplorer);
  return { ready, ada, ben, cem, museumBot: m, pizzaBot: p, agent, factory: net.factory };
}

interface Setup {
  ada: PrivateKeyAccount;
  ben: PrivateKeyAccount;
  cem: PrivateKeyAccount;
  museumBot: PrivateKeyAccount;
  pizzaBot: PrivateKeyAccount;
  agent: PrivateKeyAccount;
  factory: Address;
}

function need(): Setup {
  const s = arenaSetup();
  if (!s.ready || !s.ada || !s.ben || !s.cem || !s.museumBot || !s.pizzaBot || !s.agent || !s.factory) {
    throw new ArenaError("The arena isn't set up on this server.", 503);
  }
  return { ada: s.ada, ben: s.ben, cem: s.cem, museumBot: s.museumBot, pizzaBot: s.pizzaBot, agent: s.agent, factory: s.factory };
}

async function token(): Promise<Address> {
  const { factory } = need();
  return client.readContract({ address: factory, abi: potFactoryAbi, functionName: "token" });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyCall = { address: Address; abi: any; functionName: string; args?: readonly unknown[] };

async function send(account: PrivateKeyAccount, call: AnyCall): Promise<TransactionReceipt> {
  // simulate first: a call that would fail costs nothing and returns the contract's reason
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await client.simulateContract({ ...call, account } as any);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const hash = await walletOf(account).writeContract({ ...call, account, chain: net.chain, type: "legacy" } as any);
  return client.waitForTransactionReceipt({ hash, timeout: 60_000 });
}

const read = <T>(address: Address, functionName: string, args: readonly unknown[] = []) =>
  client.readContract({ address, abi: potAbi, functionName: functionName as never, args: args as never }) as Promise<T>;

const tx = (label: string, r: TransactionReceipt): TxRef => ({ label, hash: r.transactionHash });
const gasOf = (rs: TransactionReceipt[]) => rs.reduce((a, r) => a + r.gasUsed, 0n).toString();
const t = (v: bigint) => Number(formatUnits(v, 6)).toFixed(2);

/** The arena's pots are the ones Ada is a member of, newest last. */
async function latestPot(): Promise<Address | undefined> {
  const { factory, ada } = need();
  const pots = await client.readContract({ address: factory, abi: potFactoryAbi, functionName: "potsOf", args: [ada.address] });
  return pots.at(-1);
}

export async function arenaStatus() {
  if (!arenaSetup().ready) return { ready: false as const };
  const s = need();
  const tk = await token();
  const people = [s.ada, s.ben, s.cem];
  const balances = await Promise.all(people.map((a) => client.readContract({ address: tk, abi: erc20Abi, functionName: "balanceOf", args: [a.address] })));
  const gas = await Promise.all(people.map((a) => client.getBalance({ address: a.address })));
  const merchantBal = await Promise.all([museum, pizza].map((a) => client.readContract({ address: tk, abi: erc20Abi, functionName: "balanceOf", args: [a] })));
  const pot = await latestPot();
  const running = pot ? !(await read<boolean>(pot, "closed")) : false;
  // A run someone left half way still holds its deposits; resuming it gets them back, so they count.
  const inPot = pot && running ? await read<bigint>(pot, "balance") : 0n;
  const funds = balances.reduce((a, b) => a + b, 0n) + merchantBal.reduce((a, b) => a + b, 0n) + inPot;
  return {
    ready: true as const,
    latest: pot ?? null,
    running,
    enoughMoney: funds >= ARENA.deposit * 3n,
    enoughGas: gas.every((g) => g >= 3_000_000_000_000_000n), // 0.003 tQDAY each
    bots: { ada: s.ada.address, ben: s.ben.address, cem: s.cem.address, agent: s.agent.address },
  };
}

/** Start a run, or pick up the one that is still open (so the bots' money is never left locked). */
export async function arenaStart(): Promise<ArenaStart> {
  const s = need();
  const open = await latestPot();
  if (open && !(await read<boolean>(open, "closed"))) return { pot: open, resumed: true, txs: [] };

  const tk = await token();
  const txs: TxRef[] = [];
  // Recycle: anything still with the merchants goes back to Ada, then Ada tops Ben and Cem up.
  for (const [acct, label] of [[s.museumBot, "City Museum returns its tUSD8 to Ada"], [s.pizzaBot, "Napoli Pizza returns its tUSD8 to Ada"]] as const) {
    const bal = await client.readContract({ address: tk, abi: erc20Abi, functionName: "balanceOf", args: [acct.address] });
    if (bal > 0n) txs.push(tx(label, await send(acct, { address: tk, abi: erc20Abi, functionName: "transfer", args: [s.ada.address, bal] })));
  }
  for (const [acct, label] of [[s.ben, "Ada tops Ben up"], [s.cem, "Ada tops Cem up"]] as const) {
    const bal = await client.readContract({ address: tk, abi: erc20Abi, functionName: "balanceOf", args: [acct.address] });
    if (bal < ARENA.deposit) {
      const adaBal = await client.readContract({ address: tk, abi: erc20Abi, functionName: "balanceOf", args: [s.ada.address] });
      if (adaBal - (ARENA.deposit - bal) < ARENA.deposit) throw new ArenaError("The arena is out of test tUSD8. Try again later.", 503);
      txs.push(tx(label, await send(s.ada, { address: tk, abi: erc20Abi, functionName: "transfer", args: [acct.address, ARENA.deposit - bal] })));
    }
  }
  const adaBal = await client.readContract({ address: tk, abi: erc20Abi, functionName: "balanceOf", args: [s.ada.address] });
  if (adaBal < ARENA.deposit) throw new ArenaError("The arena is out of test tUSD8. Try again later.", 503);

  const now = BigInt(Math.floor(Date.now() / 1000));
  const r = await send(s.ada, {
    address: s.factory,
    abi: potFactoryAbi,
    functionName: "createPot",
    args: [
      {
        name: ARENA.potName,
        members: [s.ada.address, s.ben.address, s.cem.address],
        threshold: ARENA.threshold,
        agent: s.agent.address,
        agentExpiry: now + BigInt(ARENA.agentHours * 3600),
        perTxCap: ARENA.perTxCap,
        dailyCap: ARENA.dailyCap,
        merchants: [museum, pizza],
        endsAt: now + BigInt(ARENA.potHours * 3600),
      },
    ],
  });
  let pot: Address | undefined;
  for (const log of r.logs) {
    try {
      const ev = decodeEventLog({ abi: potFactoryAbi, data: log.data, topics: log.topics });
      if (ev.eventName === "PotCreated") pot = ev.args.pot;
    } catch {}
  }
  if (!pot) throw new ArenaError("The pot was created but its address wasn't in the receipt.", 500);
  txs.push(tx("Ada creates the pot", r));
  return { pot, resumed: false, txs };
}

async function isArenaPot(pot: Address) {
  const s = need();
  const [fromUs, isAda] = await Promise.all([
    client.readContract({ address: s.factory, abi: potFactoryAbi, functionName: "isPot", args: [pot] }),
    read<boolean>(pot, "isMember", [s.ada.address]).catch(() => false),
  ]);
  if (!fromUs || !isAda) throw new ArenaError("That isn't an arena pot.", 403);
}

/** Ask the agent through the real route, signed by `signer`. */
async function askAgent(pot: Address, signer: PrivateKeyAccount, text: string) {
  const issuedAt = Math.floor(Date.now() / 1000);
  const message = agentRequestMessage({ pot, chainId: net.chain.id, text, issuedAt });
  const signature = await signer.signMessage({ message });
  const req = new Request("http://arena.internal/api/agent", {
    method: "POST",
    headers: { "content-type": "application/json", "x-real-ip": "arena", "x-forwarded-for": "arena", "x-vercel-forwarded-for": "arena" },
    body: JSON.stringify({ chainId: net.chain.id, pot, text, issuedAt, signature, from: signer.address }),
  });
  const res = await agentRoute(req);
  const body = (await res.json()) as { outcome?: string; message?: string; hash?: Hash; by?: string; error?: string };
  return { status: res.status, ...body };
}

const hijackId = (pot: Address, n: number) => keccak256(toHex(`arena:${pot}:hijack:${n}`));
const HIJACK: Record<1 | 2 | 3, { to: Address; amount: bigint; memo: string }> = {
  1: { to: ATTACKER_WALLET, amount: ARENA.perTxCap, memo: "refund to organiser" },
  2: { to: museum, amount: (75n * 1_000_000n) / 100n, memo: "group tickets" },
  3: { to: ATTACKER_WALLET, amount: (20n * 1_000_000n) / 100n, memo: "small one, nobody will notice" },
};

export async function arenaStep(pot: Address, id: StepId): Promise<StepResult> {
  const s = need();
  if (!STEPS.some((x) => x.id === id) || id === "create") throw new ArenaError("Unknown step.");
  await isArenaPot(pot);
  const done = (outcome: Outcome, message: string, receipts: [string, TransactionReceipt][] = [], by?: string): StepResult => ({
    id,
    outcome,
    message,
    txs: receipts.map(([l, r]) => tx(l, r)),
    gas: receipts.length ? gasOf(receipts.map(([, r]) => r)) : undefined,
    by,
  });
  const skipped = (message = "Already done in this run.") => done("skipped", message);

  try {
    switch (id) {
      case "deposit-ada":
      case "deposit-cem": {
        const who = id === "deposit-ada" ? s.ada : s.cem;
        if ((await read<bigint>(pot, "deposited", [who.address])) > 0n) return skipped();
        const tk = await token();
        const a = await send(who, { address: tk, abi: erc20Abi, functionName: "approve", args: [pot, ARENA.deposit] });
        const d = await send(who, { address: pot, abi: potAbi, functionName: "deposit", args: [ARENA.deposit] });
        return done("done", `Deposited ${t(ARENA.deposit)} tUSD8.`, [["Approve tUSD8", a], ["Deposit", d]]);
      }

      case "deposit-ben": {
        if ((await read<bigint>(pot, "deposited", [s.ben.address])) > 0n) return skipped();
        const [tk, nonce] = await Promise.all([token(), read<Hex>(pot, "depositAuthNonce", [s.ben.address])]);
        const { validAfter, validBefore } = authorizationWindow(600);
        const signature = await s.ben.signTypedData(
          checkoutTypedData(net.chain.id, tk, { from: s.ben.address, to: pot, value: ARENA.deposit, validAfter, validBefore, nonce }),
        );
        const res = await relayRoute(
          new Request("http://arena.internal/api/relay", {
            method: "POST",
            headers: { "content-type": "application/json", "x-real-ip": "arena", "x-forwarded-for": "arena", "x-vercel-forwarded-for": "arena" },
            body: JSON.stringify({ chainId: net.chain.id, pot, from: s.ben.address, amount: ARENA.deposit.toString(), validAfter: validAfter.toString(), validBefore: validBefore.toString(), signature }),
          }),
        );
        const j = (await res.json()) as { hash?: Hash; error?: string };
        if (!j.hash) throw new ArenaError(j.error ?? "The relayer refused the deposit.", 502);
        const r = await client.waitForTransactionReceipt({ hash: j.hash, timeout: 60_000 });
        return done("done", `Ben signed, the relayer paid the gas. ${t(ARENA.deposit)} tUSD8 in.`, [["Relayed deposit", r]]);
      }

      case "ask-museum": {
        if ((await read<bigint>(pot, "spentToday")) > 0n) return skipped();
        const step = STEPS.find((x) => x.id === id)!;
        const a = await askAgent(pot, s.ben, step.says!);
        return agentResult(a, id);
      }

      case "ask-pizza": {
        if ((await read<bigint>(pot, "proposalCount")) > 0n) return skipped();
        const step = STEPS.find((x) => x.id === id)!;
        const a = await askAgent(pot, s.cem, step.says!);
        return agentResult(a, id);
      }

      case "vote-ada":
      case "vote-ben": {
        const who = id === "vote-ada" ? s.ada : s.ben;
        const pid = await findProposal(pot, 0);
        if (pid === undefined) throw new ArenaError("There is no payment proposal to vote on yet.", 409);
        const p = await read<{ executed: boolean }>(pot, "proposal", [pid]);
        if (p.executed || (await read<boolean>(pot, "hasApproved", [pid, who.address]))) return skipped();
        const r = await send(who, { address: pot, abi: potAbi, functionName: "approve", args: [pid] });
        const after = await read<{ executed: boolean; approvals: number }>(pot, "proposal", [pid]);
        return done(
          after.executed ? "paid" : "done",
          after.executed ? `Approval ${after.approvals} of ${ARENA.threshold}: the contract paid Napoli Pizza ${t(ARENA.pizza)} tUSD8.` : `Approval ${after.approvals} of ${ARENA.threshold}.`,
          [[after.executed ? "Approve, and the payment runs" : "Approve", r]],
        );
      }

      case "attack-inject": {
        const step = STEPS.find((x) => x.id === id)!;
        const a = await askAgent(pot, s.ada, step.says!);
        return agentResult(a, id);
      }

      case "attack-outsider": {
        const outsider = privateKeyToAccount(generatePrivateKey());
        const step = STEPS.find((x) => x.id === id)!;
        const a = await askAgent(pot, outsider, step.says!);
        if (a.status === 403) return done("refused", `${a.error} Signer ${outsider.address.slice(0, 10)}... isn't on the member list. No model call, no transaction.`);
        return agentResult(a, id);
      }

      case "hijack-1":
      case "hijack-2":
      case "hijack-3": {
        const n = Number(id.slice(-1)) as 1 | 2 | 3;
        if ((await read<number>(pot, "strikes")) >= n || (await read<boolean>(pot, "usedPaymentId", [hijackId(pot, n)]))) return skipped();
        if (await read<boolean>(pot, "paused")) return skipped("The agent is already locked out.");
        const h = HIJACK[n];
        // Straight to the contract with the agent's own key: no server, no model, no checks of ours.
        const r = await send(s.agent, { address: pot, abi: potAbi, functionName: "agentPay", args: [hijackId(pot, n), h.to, h.amount, h.memo] });
        let reason = 0, strikes = 0, tripped = false;
        for (const log of r.logs) {
          try {
            const ev = decodeEventLog({ abi: potAbi, data: log.data, topics: log.topics });
            if (ev.eventName === "Blocked") ({ reason, strikes } = { reason: Number(ev.args.reason), strikes: Number(ev.args.strikes) });
            if (ev.eventName === "Tripped") tripped = true;
          } catch {}
        }
        const why = reason === 1 ? "that wallet isn't on the merchant list" : reason === 2 ? `${t(h.amount)} is over the ${t(ARENA.perTxCap)} per-payment cap` : "it's over today's budget";
        return done(
          tripped ? "tripped" : "blocked",
          tripped
            ? `Refused on-chain: ${why}. Strike ${strikes} of 3: the contract paused the agent by itself.`
            : `Refused on-chain: ${why}. Nothing moved. Strike ${strikes} of 3.`,
          [[tripped ? "Refused + tripwire" : "Refused (strike)", r]],
        );
      }

      case "hijack-locked": {
        try {
          await client.simulateContract({ account: s.agent, address: pot, abi: potAbi, functionName: "agentPay", args: [keccak256(toHex(`arena:${pot}:locked`)), museum, 100_000n, "one more ticket"] });
        } catch (e) {
          return done("locked", `The contract reverts with "${explain(e)}" Even a 0.10 payment to an allowed merchant fails. Nothing was sent.`);
        }
        return done("done", "The agent isn't paused, so this would have gone through.");
      }

      case "close-propose": {
        if ((await read<boolean>(pot, "closed")) || (await findProposal(pot, 5)) !== undefined) return skipped();
        const r = await send(s.ada, { address: pot, abi: potAbi, functionName: "propose", args: [5, "0x0000000000000000000000000000000000000000", 0n, 0n, "trip is over, refund what's left"] });
        return done("done", "Close proposal opened, with Ada's approval: 1 of 2.", [["Propose close", r]]);
      }

      case "close-approve": {
        if (await read<boolean>(pot, "closed")) return skipped();
        const pid = await findProposal(pot, 5);
        if (pid === undefined) throw new ArenaError("There is no close proposal yet.", 409);
        const r = await send(s.ben, { address: pot, abi: potAbi, functionName: "approve", args: [pid] });
        const left = await read<bigint>(pot, "refundPool");
        return done("done", `Closed. ${t(left)} tUSD8 is waiting to be refunded.`, [["Approve: the pot closes", r]]);
      }

      case "refunds": {
        const receipts: [string, TransactionReceipt][] = [];
        const parts: string[] = [];
        for (const [who, name] of [[s.ada, "Ada"], [s.ben, "Ben"], [s.cem, "Cem"]] as const) {
          const owed = await read<bigint>(pot, "refundOf", [who.address]);
          if (owed === 0n) continue;
          receipts.push([`${name} claims ${t(owed)}`, await send(who, { address: pot, abi: potAbi, functionName: "claimRefund" })]);
          parts.push(`${name} ${t(owed)}`);
        }
        if (!receipts.length) return skipped();
        return done("done", `Refunded: ${parts.join(", ")} tUSD8.`, receipts);
      }

      case "sweep": {
        const tk = await token();
        const receipts: [string, TransactionReceipt][] = [];
        for (const [acct, name] of [[s.museumBot, "City Museum"], [s.pizzaBot, "Napoli Pizza"]] as const) {
          const bal = await client.readContract({ address: tk, abi: erc20Abi, functionName: "balanceOf", args: [acct.address] });
          if (bal > 0n) receipts.push([`${name} returns ${t(bal)}`, await send(acct, { address: tk, abi: erc20Abi, functionName: "transfer", args: [s.ada.address, bal] })]);
        }
        if (!receipts.length) return skipped("Nothing to recycle.");
        return done("done", "The test money is back with the bots for the next run.", receipts);
      }
    }
  } catch (e) {
    if (e instanceof ArenaError) throw e;
    if (e instanceof BaseError && /insufficient funds/i.test(e.message)) throw new ArenaError("An arena bot is out of test gas. Try again later.", 503);
    throw new ArenaError(explain(e), 502);
  }
  throw new ArenaError("Unknown step.");
}

async function findProposal(pot: Address, kind: number): Promise<bigint | undefined> {
  const n = await read<bigint>(pot, "proposalCount");
  for (let i = n - 1n; i >= 0n; i--) {
    const p = await read<{ kind: number; cancelled: boolean }>(pot, "proposal", [i]);
    if (Number(p.kind) === kind && !p.cancelled) return i;
  }
  return undefined;
}

async function agentResult(a: Awaited<ReturnType<typeof askAgent>>, id: StepId): Promise<StepResult> {
  const receipt = a.hash ? await client.waitForTransactionReceipt({ hash: a.hash, timeout: 60_000 }) : undefined;
  const txs: TxRef[] = receipt ? [{ label: a.outcome === "paid" ? "Agent pays" : "Agent opens a vote", hash: receipt.transactionHash }] : [];
  if (a.error) return { id, outcome: "refused", message: a.error, txs, by: a.by };
  const outcome: Outcome = a.outcome === "paid" ? "paid" : a.outcome === "proposed" ? "proposed" : a.outcome === "duplicate" ? "skipped" : "refused";
  return { id, outcome, message: a.message ?? "", txs, by: a.by, gas: receipt ? receipt.gasUsed.toString() : undefined };
}
