"use client";

import { Avatar } from "@/components/Avatar";
import { InviteButton, InviteWelcome } from "@/components/Invite";
import { ArrowDownLeft, ArrowUDownLeft, ArrowUpRight, CaretDown, DownloadSimple, Check, CheckCircle, CircleNotch, GasPump, Pause as PauseIcon, PaperPlaneRight, Prohibit, Lightning, Robot, Scales, ShieldCheck, UsersThree, Wallet, XCircle } from "@phosphor-icons/react";

import { authorizationWindow, checkoutTypedData, erc20Abi, txUrl } from "@aevum-kit/aevum";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { getAddress, isAddress, parseUnits, type Address, type Hash } from "viem";
import { useAccount, useReadContract, useSignMessage, useSignTypedData, useWriteContract } from "wagmi";
import { isOpen, KINDS, useActivity, useWaitingForMe, useMemberStats, useMerchantFlags, usePot, useProposals, type ActivityItem, type ProposalView } from "@/components/usePot";
import { useToken, useTokenBalance } from "@/components/useToken";
import { useTx, type TxState } from "@/components/useTx";
import { potAbi } from "@/lib/abi";
import { agentRequestMessage, MAX_REQUEST_CHARS } from "@/lib/agentMessage";
import { explain } from "@/lib/errors";
import { activityCsv, blockReason, FILTERS, matches, type ActivityFilter } from "@/lib/activity";
import { DECIMALS, money, sameAddress, short, timeLeft, when, who } from "@/lib/format";
import { directory, merchantName } from "@/lib/merchants";
import { useNetwork, } from "@/lib/network";

type Pot = NonNullable<ReturnType<typeof usePot>["data"]>;

export default function PotPage() {
  const params = useParams<{ address: string }>();
  const raw = params.address;
  const pot = raw && isAddress(raw) ? (getAddress(raw) as Address) : undefined;
  const { net } = useNetwork();
  const { address: me } = useAccount();
  const p = usePot(pot);
  const potName = p.data?.name;
  const canVote = Boolean(me && !p.data?.closed && p.data?.members.some((m) => sameAddress(m, me)));
  const waiting = useWaitingForMe(pot, p.data?.proposalCount, me, canVote).length;
  useEffect(() => {
    // "(2) Rome trip · PotPilot": a member sees from the tab that a vote is waiting for them.
    if (potName) document.title = `${waiting ? `(${waiting}) ` : ""}${potName} · PotPilot`;
  }, [potName, waiting]);

  if (!pot) return <Shell><div className="notice bad">That isn&apos;t a pot address.</div></Shell>;
  if (p.notFound) return <Shell><div className="notice bad">No pot at {short(pot)} on {net.label}. Check the network in the header.</div></Shell>;
  if (!p.data) return <Shell><div className="card empty">Loading the pot…</div></Shell>;

  const d = p.data;
  const isMember = Boolean(me && d.members.some((m) => sameAddress(m, me)));
  const now = Math.floor(Date.now() / 1000);
  const ended = now >= Number(d.endsAt);
  const agentLive = d.agent !== "0x0000000000000000000000000000000000000000" && !d.paused && !d.closed && now < Number(d.agentExpiry) && !ended;

  return (
    <Shell>
      <InviteWelcome name={d.name} me={me} isMember={isMember} />
      <section className="page-head">
        <div>
          <p className="eyebrow">
            <Link href="/">My pots</Link> / {short(pot)}
          </p>
          <div className="avatar-stack head">
            {d.members.slice(0, 8).map((m) => (
              <Avatar key={m} address={m} size={30} />
            ))}
            <span className="fine">
              {d.members.length} member{d.members.length === 1 ? "" : "s"} · {d.threshold} to decide
            </span>
          </div>
          <h1>{d.name}</h1>
          <div className="row" style={{ gap: 8, marginTop: 14 }}>
            {d.closed ? (
              <span className="status-pill">Closed</span>
            ) : d.paused ? (
              <span className="status-pill warn">Paused by a member</span>
            ) : (
              <span className="status-pill good">Active</span>
            )}
            <span className="pill">{timeLeft(d.endsAt)}</span>
            <span className="pill">
              <span className={`dot ${agentLive ? "" : "bad"}`} /> Agent {agentLive ? `on · ${timeLeft(d.agentExpiry).replace(" left", "")}` : "off"}
            </span>
            {!isMember && me && <span className="pill">You&apos;re viewing (not a member)</span>}
            {isMember && <InviteButton pot={pot} name={d.name} />}
          </div>
        </div>
        <div className="score">
          <span className="fine">In the pot</span>
          <span className="score-num">{money(d.balance, "")}</span>
          <span className="fine">tUSD8</span>
        </div>
      </section>

      <div className="pot-layout">
        {/* On phones both columns merge and the slots reorder: agent, money, votes, rules, then the rest. */}
        <div className="stack">
          {!d.closed && <div className="slot m1"><AskAgent pot={pot} d={d} isMember={isMember} agentLive={agentLive} /></div>}
          <div className="slot m3"><Proposals pot={pot} d={d} isMember={isMember} /></div>
          {isMember && !d.closed && <div className="slot m5"><ProposeForm pot={pot} d={d} /></div>}
          <div className="slot m6"><Activity pot={pot} name={d.name} /></div>
        </div>
        <div className="stack">
          {(d.closed || isMember) && <div className="slot m2">{d.closed ? <Refund pot={pot} d={d} /> : <Deposit pot={pot} />}</div>}
          <div className="slot m4"><Rules pot={pot} d={d} isMember={isMember} ended={ended} /></div>
          <div className="slot m7"><Members pot={pot} d={d} /></div>
        </div>
      </div>
    </Shell>
  );
}

function Shell({ children }: { children: React.ReactNode }) {
  return <main className="shell">{children}</main>;
}

function TxLine({ state, hash }: { state: TxState; hash?: Hash }) {
  const { net } = useNetwork();
  if (state.status === "idle") return null;
  if (state.status === "busy")
    return (
      <div className="notice busy">
        <CircleNotch size={16} className="spin" /> {state.label}
      </div>
    );
  if (state.status === "error") return <div className="notice bad">{state.error}</div>;
  const h = hash ?? state.hash;
  return (
    <div className="notice good">
      <span>{state.label}</span>
      {h && net.hasExplorer && (
        <a href={txUrl(h)} target="_blank" rel="noreferrer" className="tx-link">
          View transaction <ArrowUpRight size={12} weight="bold" />
        </a>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- ask the agent

type AgentReply = { outcome: "paid" | "proposed" | "none" | "duplicate"; message: string; hash?: Hash; by?: "gemini" | "claude" | "rules" } | { error: string };

const EXAMPLES = ["Pay the museum 12 for our 4 tickets", "Pizza for everyone, 18 tUSD8", "Metro cards, 6", "Müzeye 30 öde"];

function AskAgent({ pot, d, isMember, agentLive }: { pot: Address; d: Pot; isMember: boolean; agentLive: boolean }) {
  const { net } = useNetwork();
  const { address: me } = useAccount();
  const { signMessageAsync } = useSignMessage();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [replies, setReplies] = useState<{ q: string; a: AgentReply }[]>([]);
  const info = useQuery({
    queryKey: ["agent-info", net.chain.id],
    queryFn: async () => (await (await fetch(`/api/agent?chainId=${net.chain.id}`)).json()) as { enabled: boolean; agent: Address | null; llm: boolean; reader?: "gemini" | "claude" | "rules" },
  });
  const ours = info.data?.agent && sameAddress(info.data.agent, d.agent);

  async function ask(q: string) {
    if (!me || !q.trim()) return;
    setBusy("Sign the request in your wallet (free, no gas)…");
    try {
      const issuedAt = Math.floor(Date.now() / 1000);
      const req = { pot, chainId: net.chain.id, text: q.trim(), issuedAt };
      const signature = await signMessageAsync({ message: agentRequestMessage(req) });
      setBusy("The agent is checking the pot's rules…");
      const res = await fetch("/api/agent", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...req, from: me, signature }),
      });
      const a = (await res.json()) as AgentReply;
      setReplies((r) => [{ q: q.trim(), a }, ...r].slice(0, 6));
      if (!("error" in a)) setText("");
    } catch (e) {
      setReplies((r) => [{ q: q.trim(), a: { error: explain(e) } }, ...r].slice(0, 6));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="card agent-card">
      <div className="section-head">
        <h2>Ask the agent</h2>
        {info.data && <span className="fine">{info.data.reader === "gemini" ? "Reads requests with Gemini" : info.data.reader === "claude" ? "Reads requests with Claude" : "Rule-based reader"}</span>}
      </div>
      <p className="sub">
        Up to {money(d.perTxCap)} per payment and {money(d.remainingToday)} more today, only to allowed merchants. Bigger or new? It opens a vote instead.
      </p>
      {!isMember ? (
        <p className="fine">Only members can ask this pot&apos;s agent.</p>
      ) : !agentLive ? (
        <p className="fine">The agent is off (paused, expired or not set). Members can still propose payments below.</p>
      ) : !ours ? (
        <p className="fine">This pot&apos;s agent ({short(d.agent)}) isn&apos;t the one this app runs.</p>
      ) : (
        <>
          <form
            className="ask"
            onSubmit={(e) => {
              e.preventDefault();
              void ask(text);
            }}
          >
            <textarea
              className="field"
              rows={2}
              maxLength={MAX_REQUEST_CHARS}
              placeholder="e.g. Pay the museum 12 for our 4 tickets"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  void ask(text);
                }
              }}
            />
            <button className="btn send" aria-label="Send to the agent" disabled={Boolean(busy) || !text.trim()}>
              <PaperPlaneRight size={18} weight="fill" />
            </button>
          </form>
          <div className="chips">
            {EXAMPLES.map((x) => (
              <button key={x} type="button" className="chip-btn" onClick={() => setText(x)}>
                {x}
              </button>
            ))}
          </div>
        </>
      )}
      {(replies.length > 0 || busy) && (
        <div className="thread">
          {busy && (
            <div className="bubble agent pending">
              <CircleNotch size={16} className="spin" /> {busy}
            </div>
          )}
          {replies.map((r, i) => {
            const kind = "error" in r.a ? "bad" : r.a.outcome === "paid" ? "good" : r.a.outcome === "proposed" ? "vote" : "muted";
            return (
              <div key={i} className="exchange">
                <div className="bubble me">{r.q}</div>
                <div className={`bubble agent ${kind}`}>
                  <div className="bubble-title">
                    {kind === "good" && <CheckCircle size={16} weight="fill" />}
                    {kind === "vote" && <UsersThree size={16} weight="fill" />}
                    {kind === "bad" && <XCircle size={16} weight="fill" />}
                    {kind === "muted" && <Prohibit size={16} weight="bold" />}
                    <strong>
                      {"error" in r.a
                        ? "Not done"
                        : r.a.outcome === "paid"
                          ? "Paid"
                          : r.a.outcome === "proposed"
                            ? "Sent to the group for a vote"
                            : r.a.outcome === "duplicate"
                              ? "Already done"
                              : "Nothing sent"}
                    </strong>
                  </div>
                  <span>{"error" in r.a ? r.a.error : r.a.message}</span>
                  {!("error" in r.a) && r.a.by && (
                    <span className="read-by">
                      {r.a.by === "rules" ? (info.data?.llm ? "Read by the rule-based fallback" : "Read by the rule-based reader") : `Read by ${r.a.by === "gemini" ? "Gemini" : "Claude"}`}
                    </span>
                  )}
                  {!("error" in r.a) && r.a.hash && net.hasExplorer && (
                    <a className="tx-link" href={txUrl(r.a.hash)} target="_blank" rel="noreferrer">
                      View transaction <ArrowUpRight size={12} weight="bold" />
                    </a>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- proposals

function describe(p: ProposalView): string {
  switch (p.kind) {
    case 0:
      return `Pay ${money(p.amount)} to ${who(p.target)}`;
    case 1:
      return `Set limits: ${money(p.amount)} per payment, ${money(p.amount2)} per day`;
    case 2:
      return `${p.amount ? "Allow" : "Remove"} merchant ${who(p.target)}`;
    case 3:
      return p.target === "0x0000000000000000000000000000000000000000" ? "Remove the agent" : `Set agent ${short(p.target)} until ${when(p.amount)}`;
    case 4:
      return "Unpause the agent";
    default:
      return "Close the pot early and refund everyone";
  }
}

function Proposals({ pot, d, isMember }: { pot: Address; d: Pot; isMember: boolean }) {
  const { net } = useNetwork();
  const { address: me } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const props = useProposals(pot, d.proposalCount, me);
  const tx = useTx();
  const open = props.list.filter((p) => isOpen(p));
  const mine = isMember && !d.closed ? open.filter((p) => !p.iApproved).length : 0;
  const past = props.list.filter((p) => !open.includes(p)).slice(0, 5);

  const act = (fn: "approve" | "cancel", id: number) =>
    tx.run(
      [{ label: fn === "approve" ? "Approve" : "Cancel", send: () => writeContractAsync({ address: pot, abi: potAbi, functionName: fn, args: [BigInt(id)], chainId: net.chain.id, type: "legacy" }) }],
      fn === "approve" ? "Approved. If that was the last approval needed, it already ran." : "Proposal cancelled.",
      () => void props.refetch(),
    );

  return (
    <div className="card">
      <div className="section-head">
        <h2>
          Group decisions
          {mine > 0 && <span className="tag agent waiting">{mine} waiting for you</span>}
        </h2>
        <span className="fine">
          {d.threshold} approval{d.threshold === 1 ? "" : "s"} needed · open 3 days
        </span>
      </div>
      {open.length === 0 && <p className="empty-line">Nothing waiting for a vote. Bigger payments the agent can&apos;t make on its own show up here.</p>}
      <div className="proposals">
        {open.map((p) => (
          <div key={p.id} className="proposal">
            <div className="proposal-main">
              <strong>{describe(p)}</strong>
              {p.memo && <span className="proposal-memo">{p.memo}</span>}
              <span className="proposal-meta">
                {sameAddress(p.proposer, d.agent) ? (
                  <span className="by-agent">
                    <Robot size={14} weight="duotone" /> Proposed by the agent
                  </span>
                ) : (
                  <span>Proposed by {who(p.proposer, me)}</span>
                )}
                <span>{timeLeft(p.expiresAt)}</span>
              </span>
            </div>
            <div className="proposal-votes">
              <span className="pips" role="img" aria-label={`${p.approvals} of ${d.threshold} approvals`}>
                {Array.from({ length: d.threshold }, (_, k) => (
                  <span key={k} className={k < p.approvals ? "on" : ""} />
                ))}
                <span className="pips-num">
                  {p.approvals}/{d.threshold}
                </span>
              </span>
              {isMember && !p.iApproved && (
                <button className="btn small" disabled={tx.busy} onClick={() => void act("approve", p.id)}>
                  <Check size={14} weight="bold" /> Approve
                </button>
              )}
              {isMember && p.iApproved && (
                <span className="you-approved">
                  <CheckCircle size={14} weight="fill" /> You approved
                </span>
              )}
              {me && sameAddress(p.proposer, me) && (
                <button className="btn small ghost" disabled={tx.busy} onClick={() => void act("cancel", p.id)}>
                  Cancel
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      {past.length > 0 && (
        <details className="past-list">
          <summary>
            Past decisions ({past.length}) <CaretDown size={12} weight="bold" />
          </summary>
          {past.map((p) => (
            <div key={p.id} className="past-row">
              <span>{describe(p)}</span>
              <span className={`past-status ${p.executed ? "done" : ""}`}>{p.executed ? "Ran" : p.cancelled ? "Cancelled" : "Expired"}</span>
            </div>
          ))}
        </details>
      )}
      <TxLine state={tx.state} />
    </div>
  );
}

function ProposeForm({ pot, d }: { pot: Address; d: Pot }) {
  const { net } = useNetwork();
  const { writeContractAsync } = useWriteContract();
  const tx = useTx();
  const [kind, setKind] = useState<0 | 1 | 2 | 4 | 5>(0);
  const [target, setTarget] = useState<string>(directory[0]!.address);
  const [amount, setAmount] = useState("");
  const [amount2, setAmount2] = useState("");
  const [allow, setAllow] = useState(true);
  const [memo, setMemo] = useState("");

  async function submit() {
    let args: readonly [number, Address, bigint, bigint, string];
    try {
      const zero = "0x0000000000000000000000000000000000000000" as Address;
      if (kind === 0 || kind === 2) {
        if (!isAddress(target)) throw new Error("Pick a merchant or paste an address.");
      }
      args =
        kind === 0
          ? [0, target as Address, parseUnits(amount || "0", DECIMALS), 0n, memo]
          : kind === 1
            ? [1, zero, parseUnits(amount || "0", DECIMALS), parseUnits(amount2 || "0", DECIMALS), memo]
            : kind === 2
              ? [2, target as Address, allow ? 1n : 0n, 0n, memo]
              : [kind, zero, 0n, 0n, memo];
    } catch (e) {
      tx.setState({ status: "error", error: e instanceof Error ? e.message : "Check the fields." });
      return;
    }
    await tx.run(
      [{ label: "Propose", send: () => writeContractAsync({ address: pot, abi: potAbi, functionName: "propose", args, chainId: net.chain.id, type: "legacy" }) }],
      d.threshold === 1 ? "Done. With a 1-approval rule it ran at once." : "Proposed, with your approval counted. Others can approve it now.",
    );
  }

  const merchantOptions = [...directory.map((m) => ({ address: m.address, name: m.name })), ...d.merchantsEver.filter((m) => !merchantName(m)).map((m) => ({ address: m, name: short(m) }))];

  return (
    <details className="card">
      <summary>
        <h2>Propose something to the group</h2>
        <CaretDown size={16} weight="bold" className="caret" />
      </summary>
      <div className="form" style={{ marginTop: 14 }}>
        <label>
          <span>What</span>
          <select className="field" value={kind} onChange={(e) => setKind(Number(e.target.value) as typeof kind)}>
            <option value={0}>Pay someone</option>
            <option value={1}>Change the agent&apos;s limits</option>
            <option value={2}>Allow or remove a merchant</option>
            {d.paused && <option value={4}>Unpause the agent</option>}
            <option value={5}>Close the pot early</option>
          </select>
        </label>
        {(kind === 0 || kind === 2) && (
          <label>
            <span>{kind === 0 ? "To" : "Merchant"}</span>
            <select className="field" value={merchantOptions.some((m) => sameAddress(m.address, target)) ? target : "custom"} onChange={(e) => setTarget(e.target.value === "custom" ? "" : e.target.value)}>
              {merchantOptions.map((m) => (
                <option key={m.address} value={m.address}>
                  {m.name}
                </option>
              ))}
              <option value="custom">Another address…</option>
            </select>
            {!merchantOptions.some((m) => sameAddress(m.address, target)) && (
              <input className="field" placeholder="0x…" value={target} onChange={(e) => setTarget(e.target.value.trim())} style={{ marginTop: 8 }} />
            )}
          </label>
        )}
        {kind === 0 && (
          <label>
            <span>Amount (tUSD8)</span>
            <input className="field" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </label>
        )}
        {kind === 1 && (
          <div className="two">
            <label>
              <span>Max per payment</span>
              <input className="field" inputMode="decimal" placeholder={money(d.perTxCap, "")} value={amount} onChange={(e) => setAmount(e.target.value)} />
            </label>
            <label>
              <span>Per day</span>
              <input className="field" inputMode="decimal" placeholder={money(d.dailyCap, "")} value={amount2} onChange={(e) => setAmount2(e.target.value)} />
            </label>
          </div>
        )}
        {kind === 2 && (
          <label className="toggle">
            <input type="checkbox" checked={allow} onChange={(e) => setAllow(e.target.checked)} />
            <span>{allow ? "Allow the agent to pay it" : "Remove it from the list"}</span>
          </label>
        )}
        <label>
          <span>Note for the group (optional)</span>
          <input className="field" maxLength={140} value={memo} onChange={(e) => setMemo(e.target.value)} />
        </label>
        <button className="btn" disabled={tx.busy} onClick={() => void submit()}>
          Propose
        </button>
        <TxLine state={tx.state} />
      </div>
    </details>
  );
}

// ---------------------------------------------------------------- money in

function Deposit({ pot }: { pot: Address }) {
  const { net } = useNetwork();
  const { address: me } = useAccount();
  const token = useToken();
  const bal = useTokenBalance(me);
  const { writeContractAsync } = useWriteContract();
  const { signTypedDataAsync } = useSignTypedData();
  const tx = useTx();
  const [amount, setAmount] = useState("1");
  const [method, setMethod] = useState<"standard" | "gasless">("standard");
  const relay = useQuery({
    queryKey: ["relay-info", net.chain.id],
    queryFn: async () => (await (await fetch(`/api/relay?chainId=${net.chain.id}`)).json()) as { enabled: boolean },
  });
  const nonce = useReadContract({ address: pot, abi: potAbi, functionName: "depositAuthNonce", args: me ? [me] : undefined, chainId: net.chain.id, query: { enabled: Boolean(me) } });
  const allowance = useReadContract({
    address: token.address,
    abi: erc20Abi,
    functionName: "allowance",
    args: me ? [me, pot] : undefined,
    chainId: net.chain.id,
    query: { enabled: Boolean(me && token.address) },
  });

  let units = 0n;
  try {
    units = parseUnits(amount || "0", DECIMALS);
  } catch {
    units = 0n;
  }
  const tooMuch = bal.data !== undefined && units > (bal.data as bigint);

  async function standard() {
    const steps: { label: string; send: () => Promise<Hash> }[] = [];
    if ((allowance.data ?? 0n) < units) {
      steps.push({ label: "Approve tUSD8", send: () => writeContractAsync({ address: token.address!, abi: erc20Abi, functionName: "approve", args: [pot, units], chainId: net.chain.id, type: "legacy" }) });
    }
    steps.push({ label: "Deposit", send: () => writeContractAsync({ address: pot, abi: potAbi, functionName: "deposit", args: [units], chainId: net.chain.id, type: "legacy" }) });
    await tx.run(steps, `Deposited ${amount} tUSD8.`, () => {
      void allowance.refetch();
      void bal.refetch();
    });
  }

  async function gasless() {
    if (!me || !token.address || !nonce.data) return;
    tx.setState({ status: "busy", label: "Sign the deposit in your wallet (no gas)…" });
    try {
      const { validAfter, validBefore } = authorizationWindow(600);
      const signature = await signTypedDataAsync(
        checkoutTypedData(net.chain.id, token.address, { from: me, to: pot, value: units, validAfter, validBefore, nonce: nonce.data }),
      );
      tx.setState({ status: "busy", label: "Relaying your deposit…" });
      const res = await fetch("/api/relay", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chainId: net.chain.id, pot, from: me, amount: units.toString(), validAfter: validAfter.toString(), validBefore: validBefore.toString(), signature }),
      });
      const j = (await res.json()) as { hash?: Hash; error?: string };
      if (!j.hash) throw new Error(j.error ?? "The relayer refused the deposit.");
      tx.setState({ status: "done", label: `Deposited ${amount} tUSD8 without paying gas.`, hash: j.hash });
      setTimeout(() => {
        void nonce.refetch();
        void bal.refetch();
      }, 3000);
    } catch (e) {
      tx.setState({ status: "error", error: e instanceof Error && !("shortMessage" in e) ? e.message : explain(e) });
    }
  }

  const gaslessOn = Boolean(relay.data?.enabled);
  const disabled = tx.busy || units === 0n || tooMuch || (method === "gasless" && !gaslessOn);
  return (
    <div className="card form deposit">
      <div className="section-head">
        <h2>Add money</h2>
        <span className="wallet-bal">
          <Wallet size={14} /> {money(bal.data as bigint | undefined)}
        </span>
      </div>
      <p className="sub">What you put in decides your share of any refund.</p>
      <span className="suffix-field">
        <input className="field amount" inputMode="decimal" aria-label="Amount in tUSD8" value={amount} onChange={(e) => setAmount(e.target.value)} />
        <em>tUSD8</em>
      </span>
      {tooMuch && <span className="field-error">That&apos;s more than you have.</span>}
      <div className="segmented full" role="radiogroup" aria-label="How to deposit">
        <button type="button" role="radio" aria-checked={method === "standard"} onClick={() => setMethod("standard")}>
          <Wallet size={15} /> Standard
        </button>
        <button type="button" role="radio" aria-checked={method === "gasless"} disabled={!gaslessOn} onClick={() => setMethod("gasless")}>
          <GasPump size={15} /> Gasless
        </button>
      </div>
      <p className="fine">
        {method === "standard"
          ? "You pay a little tQDAY for gas. The first time, your wallet asks to approve tUSD8, then to deposit."
          : gaslessOn
            ? "You only sign a message. Our relayer sends it and pays the gas (EIP-3009)."
            : "Gasless deposits are off on this network."}
      </p>
      <button className="btn block" disabled={disabled} onClick={() => void (method === "standard" ? standard() : gasless())}>
        {method === "standard" ? `Deposit ${amount || 0} tUSD8` : `Sign and deposit ${amount || 0} tUSD8`}
      </button>
      <TxLine state={tx.state} />
    </div>
  );
}

function Refund({ pot, d }: { pot: Address; d: Pot }) {
  const { net } = useNetwork();
  const { address: me } = useAccount();
  const { writeContractAsync } = useWriteContract();
  const tx = useTx();
  const r = useReadContract({ address: pot, abi: potAbi, functionName: "refundOf", args: me ? [me] : undefined, chainId: net.chain.id, query: { enabled: Boolean(me), refetchInterval: 8000 } });
  return (
    <div className="card form">
      <h2>Refund</h2>
      <p className="sub">The pot is closed. {money(d.refundPool)} was left and is shared in proportion to what each member put in.</p>
      <div className="total">{money(r.data as bigint | undefined)}</div>
      <button
        className="btn"
        disabled={tx.busy || !r.data}
        onClick={() =>
          void tx.run([{ label: "Claim refund", send: () => writeContractAsync({ address: pot, abi: potAbi, functionName: "claimRefund", chainId: net.chain.id, type: "legacy" }) }], "Refund sent to your wallet.", () => void r.refetch())
        }
      >
        {r.data ? "Claim my refund" : "Nothing to claim"}
      </button>
      <TxLine state={tx.state} />
    </div>
  );
}

// ---------------------------------------------------------------- rules & members

function Rules({ pot, d, isMember, ended }: { pot: Address; d: Pot; isMember: boolean; ended: boolean }) {
  const { net } = useNetwork();
  const { writeContractAsync } = useWriteContract();
  const tx = useTx();
  const flags = useMerchantFlags(pot, d.merchantsEver);
  const allowed = d.merchantsEver.filter((_, i) => flags.data?.[i]?.result === true);
  const used = d.dailyCap > 0n ? Number(((d.dailyCap - d.remainingToday) * 100n) / d.dailyCap) : 0;

  return (
    <div className="card">
      <div className="section-head">
        <h2>Rules (on-chain)</h2>
        {isMember && !d.closed && !d.paused && (
          <button
            className="btn small warn-outline"
            disabled={tx.busy}
            title="Stops the agent at once. Unpausing needs a group vote."
            onClick={() =>
              void tx.run([{ label: "Pause", send: () => writeContractAsync({ address: pot, abi: potAbi, functionName: "pause", chainId: net.chain.id, type: "legacy" }) }], "Paused. The agent can't pay or propose until the group votes to unpause.")
            }
          >
            Pause agent
          </button>
        )}
      </div>
      <dl className="kv" style={{ marginTop: 14 }}>
        <dt>Per payment</dt>
        <dd>{money(d.perTxCap)}</dd>
        <dt>Agent per day</dt>
        <dd>{money(d.dailyCap)}</dd>
        <dt>Left today</dt>
        <dd>{money(d.remainingToday)}</dd>
        <dt>Decisions</dt>
        <dd>
          {d.threshold} of {d.members.length} members
        </dd>
        <dt>Agent</dt>
        <dd>{d.agent === "0x0000000000000000000000000000000000000000" ? "none" : `${short(d.agent)} until ${when(d.agentExpiry)}`}</dd>
        <dt>Ends</dt>
        <dd>{when(d.endsAt)}</dd>
        <dt>Tripwire</dt>
        <dd>
          <span className="strikes inline" title="Agent payments the contract refused. At 3 it pauses the agent by itself.">
            {[1, 2, 3].map((n) => (
              <i key={n} className={n <= d.strikes ? "on" : ""} />
            ))}
            <span className="fine">{d.strikes} of 3 strikes</span>
          </span>
        </dd>
      </dl>
      <div className="progress" style={{ marginTop: 14 }} aria-label="Agent budget used today">
        <span style={{ width: `${used}%` }} />
      </div>
      <p className="fine" style={{ marginTop: 6 }}>
        {used}% of today&apos;s agent budget used
      </p>
      <h3 className="mini">Allowed merchants</h3>
      <div className="chips">
        {!flags.data && d.merchantsEver.length > 0 && <span className="fine">Loading…</span>}
        {(flags.data || d.merchantsEver.length === 0) && allowed.length === 0 && <span className="fine">None. Every payment needs a vote.</span>}
        {allowed.map((m) => (
          <span key={m} className="pill" title={m}>
            {who(m)}
          </span>
        ))}
      </div>
      {ended && !d.closed && (
        <button
          className="btn block secondary"
          style={{ marginTop: 16 }}
          disabled={tx.busy}
          onClick={() =>
            void tx.run([{ label: "Close", send: () => writeContractAsync({ address: pot, abi: potAbi, functionName: "closeAfterEnd", chainId: net.chain.id, type: "legacy" }) }], "Closed. Members can claim their refunds now.")
          }
        >
          The pot has ended: close it and open refunds
        </button>
      )}
      <TxLine state={tx.state} />
    </div>
  );
}

function Members({ pot, d }: { pot: Address; d: Pot }) {
  const { address: me } = useAccount();
  const stats = useMemberStats(pot, d.members, me);
  return (
    <div className="card">
      <h2>Members</h2>
      <div className="lines" style={{ marginTop: 14 }}>
        {d.members.map((m, i) => {
          const dep = stats.data?.[i]?.result as bigint | undefined;
          const share = dep !== undefined && d.totalDeposited > 0n ? Number((dep * 1000n) / d.totalDeposited) / 10 : 0;
          return (
            <div key={m} className="line">
              <span className="member-who" title={m}>
                <Avatar address={m} size={24} />
                <span className="mono">{who(m, me)}</span>
              </span>
              <span className="num">
                {dep === undefined ? <span className="fine">…</span> : <>{money(dep)} <span className="fine">· {share}%</span></>}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- activity

const PAGE = 25;

function Activity({ pot, name }: { pot: Address; name: string }) {
  const { net } = useNetwork();
  const { address: me } = useAccount();
  const a = useActivity(pot, net.deployBlock);
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [shown, setShown] = useState(PAGE);
  const all = a.data ?? [];
  const items = all.filter((x) => matches(x, filter));
  const count = (f: ActivityFilter) => all.filter((x) => matches(x, f)).length;

  function download() {
    const csv = activityCsv(items, (addr) => merchantName(addr));
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `${name.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "pot"}-${filter}-activity.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const line = (x: ActivityItem) => {
    switch (x.type) {
      case "deposit":
        return (
          <>
            <span className="act-icon in"><ArrowDownLeft size={14} weight="bold" /></span>
            <span>
              <strong>{who(x.who, me)}</strong> added money
            </span>
            <span className="num good-text">+{money(x.amount)}</span>
          </>
        );
      case "spent":
        return (
          <>
            <span className="act-icon out">{x.byAgent ? <Robot size={14} weight="bold" /> : <Scales size={14} weight="bold" />}</span>
            <span>
              {x.byAgent ? <span className="tag agent">agent</span> : <span className="tag">vote</span>} Paid <strong>{who(x.to)}</strong>
              {x.memo && <span className="fine"> · {x.memo}</span>}
            </span>
            <span className="num">−{money(x.amount)}</span>
          </>
        );
      case "paused":
        return (
          <>
            <span className="act-icon warn"><PauseIcon size={14} weight="bold" /></span>
            <span>
              <strong>{who(x.who, me)}</strong> paused the agent
            </span>
            <span />
          </>
        );
      case "blocked":
        return (
          <>
            <span className="act-icon warn"><ShieldCheck size={14} weight="bold" /></span>
            <span>
              Refused on-chain: agent tried to pay <strong>{who(x.to)}</strong> {money(x.amount)}
              <span className="fine"> · {blockReason(x.reason)} · strike {x.strikes}</span>
            </span>
            <span />
          </>
        );
      case "tripped":
        return (
          <>
            <span className="act-icon warn"><Lightning size={14} weight="bold" /></span>
            <span>
              <strong>Tripwire:</strong> 3 refused payments, the contract paused the agent
            </span>
            <span />
          </>
        );
      case "refunded":
        return (
          <>
            <span className="act-icon"><ArrowUDownLeft size={14} weight="bold" /></span>
            <span>
              <strong>{who(x.who, me)}</strong> took a refund
            </span>
            <span className="num">−{money(x.amount)}</span>
          </>
        );
      case "executed":
        return (
          <>
            <span className="act-icon"><UsersThree size={14} weight="bold" /></span>
            <span>Group decision ran: {KINDS[x.kind]}</span>
            <span />
          </>
        );
    }
  };
  return (
    <div className="card">
      <div className="section-head">
        <h2>Activity</h2>
        <span className="fine">from the contract&apos;s events</span>
      </div>
      {all.length > 0 && (
        <div className="activity-tools">
          <div className="segmented" role="radiogroup" aria-label="Show">
            {FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                role="radio"
                aria-checked={filter === f.id}
                onClick={() => {
                  setFilter(f.id);
                  setShown(PAGE);
                }}
              >
                {f.label} <span className="fine">{count(f.id)}</span>
              </button>
            ))}
          </div>
          <button type="button" className="btn ghost small" onClick={download} disabled={items.length === 0}>
            <DownloadSimple size={15} weight="bold" /> CSV
          </button>
        </div>
      )}
      {a.isLoading && <p className="fine" style={{ marginTop: 10 }}>Reading events…</p>}
      {a.data?.length === 0 && <p className="fine" style={{ marginTop: 10 }}>Nothing yet.</p>}
      {all.length > 0 && items.length === 0 && <p className="fine" style={{ marginTop: 10 }}>Nothing of this kind yet.</p>}
      <div className="activity">
        {items.slice(0, shown).map((x, i) => (
          <div key={`${x.tx}-${i}`} className="activity-row">
            {line(x)}
            {net.hasExplorer && (
              <a href={txUrl(x.tx)} target="_blank" rel="noreferrer" aria-label="View transaction" className="act-link">
                <ArrowUpRight size={14} weight="bold" />
              </a>
            )}
          </div>
        ))}
      </div>
      {items.length > shown && (
        <button type="button" className="btn ghost small" style={{ marginTop: 10 }} onClick={() => setShown((n) => n + PAGE)}>
          Show {Math.min(PAGE, items.length - shown)} more of {items.length - shown}
        </button>
      )}
    </div>
  );
}
