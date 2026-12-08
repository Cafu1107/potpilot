"use client";

import { useQuery } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { getAddress, isAddress, parseEventLogs, parseUnits, zeroAddress, type Address } from "viem";
import { useAccount, usePublicClient, useWriteContract } from "wagmi";
import { potFactoryAbi } from "@/lib/abi";
import { explain } from "@/lib/errors";
import { DECIMALS, sameAddress, short } from "@/lib/format";
import { directory } from "@/lib/merchants";
import { useNetwork } from "@/lib/network";
import { Avatar } from "@/components/Avatar";
import {
  BookOpen, CalendarBlank, Check, Cloud, Coins, ForkKnife, HourglassMedium, Plus, Robot, SoccerBall, Storefront, Ticket, Train, UsersThree, X, type Icon,
} from "@phosphor-icons/react";

const DAY = 86400;

export default function NewPot() {
  const router = useRouter();
  const { net } = useNetwork();
  const { address: me, isConnected, chainId } = useAccount();
  const client = usePublicClient({ chainId: net.chain.id });
  const { writeContractAsync } = useWriteContract();

  const agentInfo = useQuery({
    queryKey: ["agent-info", net.chain.id],
    queryFn: async () => (await (await fetch(`/api/agent?chainId=${net.chain.id}`)).json()) as { enabled: boolean; agent: Address | null; llm: boolean },
  });

  const [name, setName] = useState("Museum trip");
  const [others, setOthers] = useState<Address[]>([]);
  const [draft, setDraft] = useState("");
  const [threshold, setThreshold] = useState(2);
  const [useAgent, setUseAgent] = useState(true);
  const [perTx, setPerTx] = useState("10");
  const [daily, setDaily] = useState("25");
  const [days, setDays] = useState(7);
  const [agentDays, setAgentDays] = useState(5);
  const [picked, setPicked] = useState<Address[]>([directory[0]!.address, directory[1]!.address, directory[2]!.address]);
  const [custom, setCustom] = useState("");
  const draftBad = draft.trim() !== "" && draft.split(/[\s,;]+/).filter(Boolean).some((a) => !isAddress(a.trim()));
  function addDraft() {
    const found = draft.split(/[\s,;]+/).map((x) => x.trim()).filter((x) => isAddress(x)).map((x) => getAddress(x));
    if (!found.length) return;
    setOthers((prev) => [...prev, ...found].filter((a, i, arr) => arr.findIndex((b) => sameAddress(a, b)) === i && !sameAddress(a, me)));
    setDraft("");
  }
  const [state, setState] = useState<{ busy?: string; error?: string }>({});

  const memberList = useMemo(() => {
    const all = [...(me ? [me] : []), ...others].filter((a, i, arr) => arr.findIndex((b) => sameAddress(a, b)) === i);
    return { all, bad: [] as string[] };
  }, [others, me]);
  const n = memberList.all.length;
  const t = Math.min(Math.max(1, threshold), Math.max(1, n));

  const customMerchants = custom
    .split(/[\s,;]+/)
    .map((s) => s.trim())
    .filter((s) => isAddress(s))
    .map((s) => getAddress(s));
  const merchants = [...picked, ...customMerchants].filter((a, i, arr) => arr.findIndex((b) => sameAddress(a, b)) === i);

  const agent = useAgent ? agentInfo.data?.agent ?? undefined : undefined;
  const problems: string[] = [];
  if (!name.trim()) problems.push("Give the pot a name.");
  if (draftBad) problems.push("The address you typed isn't valid yet. Fix it or clear the field.");
  else if (draft.trim()) problems.push("Press Add to include the address you typed.");
  if (useAgent && !agent) problems.push("The agent isn't available on this network. Untick it or set AGENT_PRIVATE_KEY on the server.");
  if (merchants.some((m) => memberList.all.some((x) => sameAddress(x, m)))) problems.push("A member can't also be a merchant.");
  let perTxUnits = 0n, dailyUnits = 0n;
  try {
    perTxUnits = parseUnits(perTx || "0", DECIMALS);
    dailyUnits = parseUnits(daily || "0", DECIMALS);
    if (perTxUnits > dailyUnits) problems.push("The per-payment cap can't be above the daily budget.");
  } catch {
    problems.push("Caps must be numbers like 10 or 2.5.");
  }
  if (agentDays > days) problems.push("The agent's session can't outlive the pot.");

  async function create() {
    if (!me || !client) return;
    setState({ busy: "Confirm in your wallet…" });
    try {
      const now = Math.floor(Date.now() / 1000);
      const hash = await writeContractAsync({
        address: net.factory!,
        abi: potFactoryAbi,
        functionName: "createPot",
        chainId: net.chain.id,
        type: "legacy",
        args: [
          {
            name: name.trim(),
            members: memberList.all,
            threshold: t,
            agent: agent ?? zeroAddress,
            agentExpiry: BigInt(agent ? now + agentDays * DAY : 0),
            perTxCap: perTxUnits,
            dailyCap: dailyUnits,
            merchants,
            endsAt: BigInt(now + days * DAY),
          },
        ],
      });
      setState({ busy: `Creating the pot on ${net.label}…` });
      const receipt = await client.waitForTransactionReceipt({ hash, pollingInterval: 1500 });
      const created = parseEventLogs({ abi: potFactoryAbi, logs: receipt.logs, eventName: "PotCreated" })[0];
      if (!created) throw new Error("The pot wasn't created.");
      router.push(`/pot/${created.args.pot}`);
    } catch (e) {
      setState({ error: explain(e) });
    }
  }

  const ready = isConnected && chainId === net.chain.id && net.factory && problems.length === 0 && n > 0;

  const icons: Record<string, Icon> = { Tickets: Ticket, Food: ForkKnife, Transport: Train, Software: Cloud, Books: BookOpen, Sports: SoccerBall };

  return (
    <main className="shell create">
      <section className="page-head">
        <div>
          <h1>Create a pot</h1>
          <p className="lede">Write the rules once. They are stored on-chain, only the group can change them, and the agent never can.</p>
        </div>
      </section>

      <div className="create-grid">
        <div className="create-form">
          <section className="fsec">
            <header>
              <h2>Name and members</h2>
              <p>Everyone here can deposit, ask the agent, vote and pause.</p>
            </header>
            <label className="fl">
              <span>Pot name</span>
              <input className="field plain" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} placeholder="Museum trip" />
            </label>
            <div className="fl">
              <span>Members</span>
              <ul className="member-list">
                {me && (
                  <li>
                    <Avatar address={me} />
                    <span className="mono">{short(me)}</span>
                    <span className="tag">You</span>
                  </li>
                )}
                {others.map((a) => (
                  <li key={a}>
                    <Avatar address={a} />
                    <span className="mono" title={a}>
                      {short(a)}
                    </span>
                    <button type="button" className="icon-btn" aria-label={`Remove ${a}`} onClick={() => setOthers(others.filter((x) => !sameAddress(x, a)))}>
                      <X size={14} weight="bold" />
                    </button>
                  </li>
                ))}
              </ul>
              <div className="add-row">
                <input
                  className={`field ${draftBad ? "invalid" : ""}`}
                  placeholder="Paste a wallet address, 0x…"
                  value={draft}
                  aria-invalid={draftBad}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      addDraft();
                    }
                  }}
                />
                <button type="button" className="btn secondary" disabled={!draft.trim() || draftBad} onClick={addDraft}>
                  <Plus size={16} weight="bold" /> Add
                </button>
              </div>
              {draftBad && <span className="field-error">That doesn&apos;t look like a wallet address.</span>}
            </div>
          </section>

          <section className="fsec">
            <header>
              <h2>Decisions</h2>
              <p>How many members must approve a bigger payment, a new merchant, a rule change or closing early.</p>
            </header>
            <div className="segmented" role="radiogroup" aria-label="Approvals needed">
              {Array.from({ length: Math.max(1, n) }, (_, i) => i + 1).map((k) => (
                <button key={k} type="button" role="radio" aria-checked={k === t} onClick={() => setThreshold(k)}>
                  {k} of {Math.max(1, n)}
                </button>
              ))}
            </div>
          </section>

          <section className="fsec">
            <header className="row-between">
              <div>
                <h2>The agent</h2>
                <p>Pays on its own only inside these limits. Anything else becomes a proposal.</p>
              </div>
              <button type="button" role="switch" aria-checked={useAgent} aria-label="Give this pot an AI agent" className="switch" onClick={() => setUseAgent(!useAgent)}>
                <span />
              </button>
            </header>
            {useAgent ? (
              <>
                <div className="two">
                  <label className="fl">
                    <span>Max per payment</span>
                    <span className="suffix-field">
                      <input className="field" inputMode="decimal" value={perTx} onChange={(e) => setPerTx(e.target.value)} />
                      <em>tUSD8</em>
                    </span>
                  </label>
                  <label className="fl">
                    <span>Budget per day</span>
                    <span className="suffix-field">
                      <input className="field" inputMode="decimal" value={daily} onChange={(e) => setDaily(e.target.value)} />
                      <em>tUSD8</em>
                    </span>
                  </label>
                </div>
                <label className="fl">
                  <span>Agent access ends after</span>
                  <span className="suffix-field narrow">
                    <input className="field" type="number" min={1} max={days} value={agentDays} onChange={(e) => setAgentDays(Number(e.target.value))} />
                    <em>days</em>
                  </span>
                </label>
                <p className="fine">
                  Agent wallet {agentInfo.data?.agent ? <code>{short(agentInfo.data.agent)}</code> : "not available on this network"}
                </p>
              </>
            ) : (
              <p className="fine">No agent. Every payment will be a group vote.</p>
            )}
          </section>

          {useAgent && (
            <section className="fsec">
              <header>
                <h2>Where the agent may pay</h2>
                <p>Paying anyone else always needs a vote.</p>
              </header>
              <div className="merchant-picks">
                {directory.map((m) => {
                  const on = picked.some((p) => sameAddress(p, m.address));
                  const I = icons[m.category] ?? Storefront;
                  return (
                    <button
                      type="button"
                      key={m.address}
                      className="merchant-pick"
                      aria-pressed={on}
                      onClick={() => setPicked(on ? picked.filter((p) => !sameAddress(p, m.address)) : [...picked, m.address])}
                    >
                      <I size={20} weight="duotone" />
                      <span className="mp-text">
                        <strong>{m.name}</strong>
                        <span>{m.category}</span>
                      </span>
                      <span className="mp-check">{on && <Check size={12} weight="bold" />}</span>
                    </button>
                  );
                })}
              </div>
              <label className="fl">
                <span>Other merchant addresses (optional)</span>
                <input className="field" placeholder="0x…" value={custom} onChange={(e) => setCustom(e.target.value)} />
              </label>
            </section>
          )}

          <section className="fsec">
            <header>
              <h2>Duration</h2>
              <p>After this, anyone can close the pot and everyone takes back their share of what&apos;s left.</p>
            </header>
            <div className="segmented" role="radiogroup" aria-label="Pot duration">
              {[1, 7, 30, 90].map((d) => (
                <button key={d} type="button" role="radio" aria-checked={days === d} onClick={() => { setDays(d); if (agentDays > d) setAgentDays(d); }}>
                  {d === 1 ? "1 day" : `${d} days`}
                </button>
              ))}
            </div>
          </section>
        </div>

        <aside className="preview">
          <div className="preview-card">
            <div className="preview-head">
              <span className="fine">Preview</span>
              <h3>{name.trim() || "Untitled pot"}</h3>
              <div className="avatar-stack">
                {memberList.all.slice(0, 6).map((a) => (
                  <Avatar key={a} address={a} size={26} />
                ))}
                <span className="fine">
                  {n} member{n === 1 ? "" : "s"}
                </span>
              </div>
            </div>
            <dl className="preview-rules">
              <div>
                <dt>
                  <UsersThree size={16} /> Decisions
                </dt>
                <dd>
                  {t} of {Math.max(1, n)}
                </dd>
              </div>
              <div>
                <dt>
                  <Robot size={16} /> Agent
                </dt>
                <dd>{agent ? `${agentDays} days` : "Off"}</dd>
              </div>
              {agent && (
                <>
                  <div>
                    <dt>
                      <Coins size={16} /> Per payment
                    </dt>
                    <dd>{perTx || 0} tUSD8</dd>
                  </div>
                  <div>
                    <dt>
                      <CalendarBlank size={16} /> Per day
                    </dt>
                    <dd>{daily || 0} tUSD8</dd>
                  </div>
                  <div>
                    <dt>
                      <Storefront size={16} /> Merchants
                    </dt>
                    <dd>{merchants.length}</dd>
                  </div>
                </>
              )}
              <div>
                <dt>
                  <HourglassMedium size={16} /> Ends in
                </dt>
                <dd>{days === 1 ? "1 day" : `${days} days`}</dd>
              </div>
            </dl>
            <p className="preview-words">
              {agent
                ? `Members ask in plain words. Up to ${perTx || 0} tUSD8 per payment and ${daily || 0} a day go out at once to the ${merchants.length} allowed merchant${merchants.length === 1 ? "" : "s"}. Anything else needs ${t} approval${t === 1 ? "" : "s"}.`
                : `Every payment needs ${t} approval${t === 1 ? "" : "s"}.`}{" "}
              Any member can pause the agent instantly.
            </p>
            {problems.length > 0 && (
              <div className="notice warn">
                {problems.map((p) => (
                  <span key={p}>{p}</span>
                ))}
              </div>
            )}
            {state.error && <div className="notice bad">{state.error}</div>}
            {!net.factory && <div className="notice warn">No PotFactory is configured on {net.label}.</div>}
            <button className="btn big block" disabled={!ready || Boolean(state.busy)} onClick={create}>
              {state.busy ?? (isConnected ? "Create pot" : "Connect your wallet first")}
            </button>
            <p className="fine center">One transaction on {net.chain.name}.</p>
          </div>
        </aside>
      </div>
    </main>
  );
}
