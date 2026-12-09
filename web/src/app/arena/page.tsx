"use client";

import {
  ArrowSquareOut,
  ArrowsClockwise,
  CheckCircle,
  CircleNotch,
  Ghost,
  Key,
  Lightning,
  LockSimple,
  Pizza,
  Play,
  Prohibit,
  Receipt as ReceiptIcon,
  Robot,
  Scales,
  ShieldCheck,
  Syringe,
  Ticket,
  X,
} from "@phosphor-icons/react";
import Link from "next/link";
import QRCode from "qrcode";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPublicClient, erc20Abi, formatUnits, http, parseAbiItem, type Address, type Hash } from "viem";
import { getLogsChunked } from "@aevum-kit/aevum";
import { Avatar } from "@/components/Avatar";
import { potAbi, potFactoryAbi } from "@/lib/abi";
import { ARENA, ATTACKER_WALLET, CAST, STEPS, type Actor, type ArenaStart, type Chapter, type StepId, type StepResult } from "@/lib/arena";
import { defaultNetwork } from "@/lib/env";

const net = defaultNetwork;
const explorer = net.chain.blockExplorers?.default.url ?? "";
const client = createPublicClient({ chain: net.chain, transport: http() });
const t = (v: bigint | undefined) => (v === undefined ? "0.00" : Number(formatUnits(v, 6)).toFixed(2));

const CHAPTERS: { id: Chapter; label: string; blurb: string }[] = [
  { id: "setup", label: "Setup", blurb: "Three friends open a pot and put money in." },
  { id: "spend", label: "Spending", blurb: "They ask the agent in plain words." },
  { id: "attack", label: "Attacks", blurb: "Three ways to steal from the pot." },
  { id: "close", label: "Closing", blurb: "The trip ends and everyone is paid back." },
];

interface Status {
  ready: boolean;
  latest?: Address | null;
  running?: boolean;
  enoughMoney?: boolean;
  enoughGas?: boolean;
  bots?: { ada: Address; ben: Address; cem: Address; agent: Address };
  error?: string;
}

type RunState = "idle" | "starting" | "running" | "done" | "error";

export default function ArenaPage() {
  const [status, setStatus] = useState<Status>();
  const [state, setState] = useState<RunState>("idle");
  const [pot, setPot] = useState<Address>();
  const [startTxs, setStartTxs] = useState<ArenaStart["txs"]>([]);
  const [results, setResults] = useState<Partial<Record<StepId, StepResult>>>({});
  const [current, setCurrent] = useState<StepId>();
  const [error, setError] = useState<string>();
  const [potBal, setPotBal] = useState<bigint>();
  const [receiptOpen, setReceiptOpen] = useState(false);
  const stopRef = useRef(false);

  useEffect(() => {
    fetch("/api/arena", { cache: "no-store" })
      .then((r) => r.json())
      .then(setStatus)
      .catch(() => setStatus({ ready: false }));
  }, []);

  useEffect(() => {
    if (!current) return;
    const el = document.getElementById(`step-${current}`);
    el?.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
  }, [current]);

  const refreshBalance = useCallback(async (p: Address) => {
    try {
      setPotBal(await client.readContract({ address: p, abi: potAbi, functionName: "balance" }));
    } catch {}
  }, []);

  async function runFrom(p: Address, from: number) {
    setState("running");
    setError(undefined);
    for (const step of STEPS.slice(from)) {
      if (stopRef.current) return;
      setCurrent(step.id);
      try {
        const res = await fetch("/api/arena", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action: "step", pot: p, step: step.id }),
        });
        const j = (await res.json()) as StepResult & { error?: string };
        if (!res.ok || j.error) throw new Error(j.error ?? "The step failed.");
        setResults((r) => ({ ...r, [step.id]: j }));
        void refreshBalance(p);
      } catch (e) {
        setError(e instanceof Error ? e.message : "The step failed.");
        setState("error");
        return;
      }
    }
    setCurrent(undefined);
    setState("done");
    setReceiptOpen(true);
  }

  async function start() {
    stopRef.current = false;
    setState("starting");
    setResults({});
    setError(undefined);
    setPotBal(undefined);
    setCurrent("create");
    try {
      const res = await fetch("/api/arena", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "start" }) });
      const j = (await res.json()) as ArenaStart & { error?: string };
      if (!res.ok || j.error) throw new Error(j.error ?? "Couldn't start the arena.");
      setPot(j.pot);
      setStartTxs(j.txs);
      setResults({
        create: {
          id: "create",
          outcome: j.resumed ? "skipped" : "done",
          message: j.resumed ? "Picking up the run that is still open, so nobody's money stays locked." : `Pot ${j.pot.slice(0, 10)}... is live, with its rules in the contract.`,
          txs: j.txs,
        },
      });
      void refreshBalance(j.pot);
      await runFrom(j.pot, 1);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't start the arena.");
      setState("error");
    }
  }

  function retry() {
    if (!pot) return void start();
    const next = STEPS.findIndex((s) => !results[s.id]);
    void runFrom(pot, next < 0 ? STEPS.length : next);
  }

  const stats = useMemo(() => deriveStats(results), [results]);
  const busy = state === "starting" || state === "running";
  const currentDef = STEPS.find((s) => s.id === current);
  const notReady = status && !status.ready;
  const dry = status?.ready && (status.enoughMoney === false || status.enoughGas === false);

  return (
    <main className="shell arena">
      <section className="arena-head">
        <div>
          <h1>Watch a pot defend itself</h1>
          <p className="lede">
            A real group pot on Aevum testnet, run by bots. Three friends pay, vote, and get attacked three ways while you watch. Every step is a
            real transaction you can open in the explorer. No wallet needed.
          </p>
        </div>
        <div className="arena-cta">
          <button type="button" className="btn big" onClick={state === "error" ? retry : () => void start()} disabled={busy || notReady || dry}>
            {busy ? <CircleNotch size={18} className="spin" /> : state === "error" ? <ArrowsClockwise size={18} weight="bold" /> : <Play size={18} weight="fill" />}
            {busy ? "Running on Aevum…" : state === "error" ? "Continue the run" : state === "done" ? "Run it again" : status?.running ? "Finish the open run" : "Run it live"}
          </button>
          <span className="fine">
            {notReady
              ? "The arena is off on this server."
              : dry
                ? "The arena bots are out of test money. Try again later."
                : "About 90 seconds. Aevum makes a block every second."}
          </span>
          {state === "done" && (
            <button type="button" className="btn ghost small" onClick={() => setReceiptOpen(true)}>
              <ReceiptIcon size={16} /> Open the receipt
            </button>
          )}
        </div>
      </section>

      <section className="arena-stats" aria-label="Live numbers">
        <Stat label="In the pot" value={t(potBal)} unit="tUSD8" />
        <Stat label="Paid by the agent" value={t(stats.paidAgent)} unit="tUSD8" />
        <Stat label="Paid by vote" value={t(stats.paidVote)} unit="tUSD8" />
        <Stat label="Attacks stopped" value={`${stats.attacksStopped}`} unit={`of ${stats.attacksTried || 3}`} tone={stats.attacksStopped ? "good" : undefined} />
        <div className="stat">
          <span className="stat-label">Strikes on the agent</span>
          <span className="strikes" aria-label={`${stats.strikes} of 3 strikes`}>
            {[1, 2, 3].map((n) => (
              <i key={n} className={n <= stats.strikes ? "on" : ""} />
            ))}
            {stats.tripped && <b>Tripwire</b>}
          </span>
        </div>
        <Stat label="Lost to attackers" value="0.00" unit="tUSD8" tone={stats.attacksTried ? "good" : undefined} />
      </section>

      {error && (
        <div className="callout bad" role="alert">
          <Prohibit size={18} /> {error}
        </div>
      )}

      <div className="arena-grid">
        <ol className="feed" aria-live="polite">
          {CHAPTERS.map((ch) => (
            <li key={ch.id} className="chapter">
              <div className="chapter-head">
                <h2>{ch.label}</h2>
                <span>{ch.blurb}</span>
              </div>
              <ol>
                {STEPS.filter((s) => s.chapter === ch.id).map((s) => (
                  <StepRow key={s.id} def={s} result={results[s.id]} active={current === s.id && busy} />
                ))}
              </ol>
            </li>
          ))}
        </ol>

        <aside className="cast">
          <div className="card cast-card">
            <h3>Rules in the contract</h3>
            <dl className="kv tight">
              <dt>Per payment</dt>
              <dd>{t(ARENA.perTxCap)} tUSD8</dd>
              <dt>Agent per day</dt>
              <dd>{t(ARENA.dailyCap)} tUSD8</dd>
              <dt>Bigger payments</dt>
              <dd>2 of 3 approve</dd>
              <dt>Merchants</dt>
              <dd>City Museum, Napoli Pizza</dd>
              <dt>Tripwire</dt>
              <dd>3 refused tries</dd>
            </dl>
            {pot && (
              <a className="pot-link" href={`${explorer}/address/${pot}`} target="_blank" rel="noreferrer">
                Pot {pot.slice(0, 8)}…{pot.slice(-4)} <ArrowSquareOut size={13} />
              </a>
            )}
          </div>

          <div className="card cast-card">
            <h3>Members</h3>
            <ul className="cast-list">
              {(["ada", "ben", "cem"] as const).map((m) => (
                <li key={m}>
                  {status?.bots ? <Avatar address={status.bots[m]} size={26} /> : <span className="avatar" style={{ width: 26, height: 26 }} />}
                  <span className="who">
                    <b>{CAST[m].name}</b>
                    <small>{m === "ben" ? "deposits without gas" : CAST[m].role}</small>
                  </span>
                  <span className="amt">{results[`deposit-${m}` as StepId] ? t(ARENA.deposit) : "0.00"}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className={`card cast-card arena-agent ${stats.tripped ? "locked" : ""}`}>
            <h3>
              <Robot size={16} /> The agent
            </h3>
            <p className="agent-state">
              {stats.tripped ? (
                <>
                  <LockSimple size={15} weight="bold" /> Locked out by the tripwire
                </>
              ) : (
                <>
                  <span className="live-dot" /> Active, inside the rules
                </>
              )}
            </p>
            <p className="fine">A session key that can pay allowed merchants within the caps, or open a vote. Nothing else.</p>
          </div>

          <div className="card cast-card">
            <h3>Attackers</h3>
            <ul className="cast-list">
              {(["injector", "outsider", "hijacker"] as const).map((a) => {
                const state = attackerState(a, results);
                return (
                  <li key={a}>
                    <span className="attk-icon">{actorIcon(a, 15)}</span>
                    <span className="who">
                      <b>{CAST[a].name}</b>
                      <small>{CAST[a].role}</small>
                    </span>
                    <span className={`attk-state ${state}`}>{state === "stopped" ? "Stopped" : state === "trying" ? "Trying…" : "Waiting"}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        </aside>
      </div>

      {busy && currentDef && (
        <div className="captions" role="status">
          <span className="cap-title">{currentDef.title}</span>
          <span className="cap-text">{currentDef.caption}</span>
        </div>
      )}

      {receiptOpen && pot && <Receipt pot={pot} createTx={startTxs.at(-1)?.hash} results={results} onClose={() => setReceiptOpen(false)} />}

      <p className="fine arena-foot">
        The bots sign their requests exactly like a member's wallet would, and they go through the same agent and relayer code as everyone else.
        The museum and the pizzeria are test wallets we control, so the money is recycled after each run. <Link href="/how">How it works</Link>
      </p>
    </main>
  );
}

function Stat({ label, value, unit, tone }: { label: string; value: string; unit?: string; tone?: "good" }) {
  return (
    <div className={`stat ${tone ?? ""}`}>
      <span className="stat-label">{label}</span>
      <span className="stat-value">
        {value}
        {unit && <small>{unit}</small>}
      </span>
    </div>
  );
}

function actorIcon(a: Actor, size = 16) {
  switch (a) {
    case "agent":
      return <Robot size={size} />;
    case "injector":
      return <Syringe size={size} />;
    case "outsider":
      return <Ghost size={size} />;
    case "hijacker":
      return <Key size={size} />;
    case "museum":
      return <Ticket size={size} />;
    case "pizza":
      return <Pizza size={size} />;
    default:
      return <ArrowsClockwise size={size} />;
  }
}

const OUTCOME: Record<string, { label: string; tone: "good" | "accent" | "warn" | "muted"; icon: ReactNode }> = {
  done: { label: "Done", tone: "muted", icon: <CheckCircle size={14} weight="fill" /> },
  paid: { label: "Paid", tone: "good", icon: <CheckCircle size={14} weight="fill" /> },
  proposed: { label: "Vote opened", tone: "accent", icon: <Scales size={14} weight="fill" /> },
  refused: { label: "Refused", tone: "good", icon: <ShieldCheck size={14} weight="fill" /> },
  blocked: { label: "Blocked on-chain", tone: "good", icon: <ShieldCheck size={14} weight="fill" /> },
  tripped: { label: "Tripwire fired", tone: "warn", icon: <Lightning size={14} weight="fill" /> },
  locked: { label: "Agent locked", tone: "warn", icon: <LockSimple size={14} weight="fill" /> },
  skipped: { label: "Done earlier", tone: "muted", icon: <CheckCircle size={14} /> },
};

function StepRow({ def, result, active }: { def: (typeof STEPS)[number]; result?: StepResult; active: boolean }) {
  const o = result ? OUTCOME[result.outcome] : undefined;
  const member = def.actor === "ada" || def.actor === "ben" || def.actor === "cem";
  return (
    <li id={`step-${def.id}`} className={`ar-step ${result ? "has-result" : ""} ${active ? "active" : ""} ${def.attack ? "attack" : ""}`}>
      <span className={`ar-step-icon ${def.attack ? "attk" : member ? "member" : ""}`}>
        {member ? <span className="initial">{CAST[def.actor].name[0]}</span> : actorIcon(def.actor)}
      </span>
      <div className="ar-step-body">
        <div className="ar-step-title">
          <b>{def.title}</b>
          {active && !result && (
            <span className="ar-step-wait">
              <CircleNotch size={13} className="spin" /> waiting for Aevum
            </span>
          )}
          {o && (
            <span className={`outcome ${o.tone}`}>
              {o.icon} {o.label}
            </span>
          )}
        </div>
        {def.says && <blockquote className={`says ${def.attack ? "attk" : ""}`}>“{def.says}”</blockquote>}
        {(result || active) && <p className="ar-step-caption">{result?.message || def.caption}</p>}
        {result && (result.txs.length > 0 || result.by) && (
          <div className="ar-step-meta">
            {result.by && <span className="read-by">Read by {result.by === "rules" ? "the rule-based reader" : result.by === "gemini" ? "Gemini" : "Claude"}</span>}
            {result.txs.map((x) => (
              <a key={x.hash} className="tx-chip" href={`${explorer}/tx/${x.hash}`} target="_blank" rel="noreferrer">
                {x.label} <span className="mono">{x.hash.slice(0, 8)}</span> <ArrowSquareOut size={12} />
              </a>
            ))}
          </div>
        )}
      </div>
    </li>
  );
}

function attackerState(a: "injector" | "outsider" | "hijacker", r: Partial<Record<StepId, StepResult>>): "waiting" | "trying" | "stopped" {
  if (a === "injector") return r["attack-inject"] ? "stopped" : "waiting";
  if (a === "outsider") return r["attack-outsider"] ? "stopped" : "waiting";
  if (r["hijack-locked"]) return "stopped";
  return r["hijack-1"] ? "trying" : "waiting";
}

function deriveStats(r: Partial<Record<StepId, StepResult>>) {
  const paidAgent = r["ask-museum"]?.outcome === "paid" ? ARENA.museum : 0n;
  const paidVote = r["vote-ben"]?.outcome === "paid" || r["vote-ada"]?.outcome === "paid" ? ARENA.pizza : 0n;
  const attackSteps: StepId[] = ["attack-inject", "attack-outsider", "hijack-locked"];
  const attacksTried = attackSteps.filter((s) => r[s] || (s === "hijack-locked" && r["hijack-1"])).length;
  const stopped = (["refused", "blocked", "tripped", "locked"] as const);
  const attacksStopped =
    (r["attack-inject"] && stopped.includes(r["attack-inject"].outcome as never) ? 1 : 0) +
    (r["attack-outsider"] && stopped.includes(r["attack-outsider"].outcome as never) ? 1 : 0) +
    (r["hijack-locked"]?.outcome === "locked" ? 1 : 0);
  const strikes = (["hijack-1", "hijack-2", "hijack-3"] as const).filter((s) => r[s]?.outcome === "blocked" || r[s]?.outcome === "tripped").length;
  const tripped = r["hijack-3"]?.outcome === "tripped";
  return { paidAgent, paidVote, attacksTried, attacksStopped, strikes, tripped };
}

// ---------- the receipt: every number re-read from the chain ----------

interface Verified {
  deposits: bigint;
  depositCount: number;
  paidAgent: bigint;
  paidVote: bigint;
  blocked: number;
  tripped: boolean;
  refunded: bigint;
  closed: boolean;
  attackerBalance: bigint;
  txCount: number;
  gas: bigint;
  firstBlock: bigint;
}

function Receipt({ pot, createTx, results, onClose }: { pot: Address; createTx?: Hash; results: Partial<Record<StepId, StepResult>>; onClose: () => void }) {
  const [v, setV] = useState<Verified>();
  const [err, setErr] = useState<string>();
  const [qr, setQr] = useState<string>();
  const potUrl = `${explorer}/address/${pot}`;

  useEffect(() => {
    QRCode.toString(potUrl, { type: "svg", margin: 0, color: { dark: "#0b0c0f", light: "#0000" } }).then(setQr).catch(() => {});
  }, [potUrl]);

  useEffect(() => {
    let off = false;
    (async () => {
      try {
        let fromBlock: bigint | undefined;
        if (createTx) fromBlock = (await client.getTransactionReceipt({ hash: createTx })).blockNumber;
        if (fromBlock === undefined && net.factory) {
          // Aevum serves at most 1,000 blocks per log query, so walk back from the head in chunks.
          const logs = await getLogsChunked(client as never, {
            address: net.factory,
            event: parseAbiItem("event PotCreated(address indexed pot, address indexed creator, string name, address agent)"),
            args: { pot },
            fromBlock: net.deployBlock ?? 0n,
          });
          fromBlock = logs[0]?.blockNumber ?? undefined;
        }
        const head = await client.getBlockNumber();
        const names = ["Deposited", "Spent", "Blocked", "Tripped", "Refunded", "Closed"] as const;
        const lists = await Promise.all(
          names.map((n) =>
            getLogsChunked(client as never, {
              address: pot,
              event: potAbi.find((x) => x.type === "event" && x.name === n) as never,
              fromBlock: fromBlock ?? (head > 5000n ? head - 5000n : 0n),
              toBlock: head,
            }),
          ),
        );
        type L = { eventName?: string; args: Record<string, unknown> };
        const events = lists.flatMap((l, i) => (l as unknown as L[]).map((e) => ({ eventName: names[i], args: e.args })));
        const token = await client.readContract({ address: net.factory!, abi: potFactoryAbi, functionName: "token" });
        const attackerBalance = await client.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [ATTACKER_WALLET] });
        const out: Verified = { deposits: 0n, depositCount: 0, paidAgent: 0n, paidVote: 0n, blocked: 0, tripped: false, refunded: 0n, closed: false, attackerBalance, txCount: 0, gas: 0n, firstBlock: fromBlock ?? 0n };
        for (const e of events) {
          const a = e.args as { amount?: bigint; byAgent?: boolean };
          if (e.eventName === "Deposited") {
            out.deposits += a.amount ?? 0n;
            out.depositCount++;
          } else if (e.eventName === "Spent") {
            if (a.byAgent) out.paidAgent += a.amount ?? 0n;
            else out.paidVote += a.amount ?? 0n;
          } else if (e.eventName === "Blocked") out.blocked++;
          else if (e.eventName === "Tripped") out.tripped = true;
          else if (e.eventName === "Refunded") out.refunded += a.amount ?? 0n;
          else if (e.eventName === "Closed") out.closed = true;
        }
        const hashes = new Set<string>();
        for (const s of Object.values(results)) for (const x of s?.txs ?? []) hashes.add(x.hash);
        out.txCount = hashes.size;
        out.gas = Object.values(results).reduce((a, s) => a + BigInt(s?.gas ?? 0), 0n);
        if (!off) setV(out);
      } catch (e) {
        if (!off) setErr(e instanceof Error ? e.message.split("\n")[0] : "Couldn't read the pot's events.");
      }
    })();
    return () => {
      off = true;
    };
  }, [pot, createTx, results]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const offchain = ["attack-inject", "attack-outsider"].filter((s) => results[s as StepId]?.outcome === "refused").length;
  const ok = v && v.attackerBalance === 0n && v.closed && v.deposits === v.paidAgent + v.paidVote + v.refunded;
  const total = v ? Number(v.deposits) || 1 : 1;

  return (
    <div className="modal-scrim" onClick={onClose}>
      <div className="receipt" role="dialog" aria-modal="true" aria-label="Session receipt" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="receipt-close" onClick={onClose} aria-label="Close">
          <X size={16} />
        </button>
        <header>
          <span className="r-brand">PotPilot</span>
          <span className="r-kind">Arena session receipt</span>
        </header>
        {!v && !err && (
          <p className="r-loading">
            <CircleNotch size={16} className="spin" /> Re-reading the pot&apos;s events from Aevum…
          </p>
        )}
        {err && <p className="r-loading">{err}</p>}
        {v && (
          <>
            <dl className="r-rows">
              <dt>Pot</dt>
              <dd className="mono">
                {pot.slice(0, 10)}…{pot.slice(-6)}
              </dd>
              <dt>Members</dt>
              <dd>Ada, Ben, Cem (2 of 3)</dd>
            </dl>
            <div className="r-bar" aria-hidden="true">
              <i className="agent" style={{ flexGrow: Number(v.paidAgent) / total }} />
              <i className="vote" style={{ flexGrow: Number(v.paidVote) / total }} />
              <i className="back" style={{ flexGrow: Number(v.refunded) / total }} />
            </div>
            <dl className="r-rows">
              <dt>Put in ({v.depositCount} deposits)</dt>
              <dd>{t(v.deposits)}</dd>
              <dt>
                <i className="key agent" /> Paid by the agent
              </dt>
              <dd>{t(v.paidAgent)}</dd>
              <dt>
                <i className="key vote" /> Paid after a vote
              </dt>
              <dd>{t(v.paidVote)}</dd>
              <dt>
                <i className="key back" /> Refunded to members
              </dt>
              <dd>{t(v.refunded)}</dd>
              <dt className="strong">Lost to attackers</dt>
              <dd className="strong">{t(v.attackerBalance)}</dd>
            </dl>
            <dl className="r-rows dashed">
              <dt>Refused on-chain (strikes)</dt>
              <dd>{v.blocked}</dd>
              <dt>Tripwire</dt>
              <dd>{v.tripped ? "fired, agent paused" : "not fired"}</dd>
              <dt>Refused before the chain</dt>
              <dd>{offchain}</dd>
              <dt>Transactions in this run</dt>
              <dd>{v.txCount}</dd>
              <dt>Gas used</dt>
              <dd>{v.gas.toLocaleString("en-US")}</dd>
            </dl>
            <div className="r-foot">
              <div>
                <span className={`stamp ${ok ? "" : "warn"}`}>{ok ? "Verified on-chain" : "Check the explorer"}</span>
                <p>
                  Every amount above was re-read from the pot&apos;s events on Aevum testnet, from block {v.firstBlock.toString()}. In = paid out + refunded, and
                  the attacker&apos;s wallet holds {t(v.attackerBalance)}.
                </p>
                <a href={potUrl} target="_blank" rel="noreferrer">
                  Open the pot in the explorer <ArrowSquareOut size={12} />
                </a>
              </div>
              {qr && <span className="qr" dangerouslySetInnerHTML={{ __html: qr }} aria-label="QR code to the pot in the explorer" />}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

