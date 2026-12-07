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
  const [others, setOthers] = useState("");
  const [threshold, setThreshold] = useState(2);
  const [useAgent, setUseAgent] = useState(true);
  const [perTx, setPerTx] = useState("10");
  const [daily, setDaily] = useState("25");
  const [days, setDays] = useState(7);
  const [agentDays, setAgentDays] = useState(5);
  const [picked, setPicked] = useState<Address[]>([directory[0]!.address, directory[1]!.address, directory[2]!.address]);
  const [custom, setCustom] = useState("");
  const [state, setState] = useState<{ busy?: string; error?: string }>({});

  const memberList = useMemo(() => {
    const extra = others
      .split(/[\s,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const bad = extra.filter((a) => !isAddress(a));
    const good = extra.filter((a) => isAddress(a)).map((a) => getAddress(a));
    const all = [...(me ? [me] : []), ...good].filter((a, i, arr) => arr.findIndex((b) => sameAddress(a, b)) === i);
    return { all, bad };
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
  if (memberList.bad.length) problems.push(`Not an address: ${memberList.bad[0]}`);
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

  return (
    <main className="shell">
      <section className="page-head">
        <div>
          <p className="eyebrow">New pot</p>
          <h1>Write the rules once. The contract keeps them.</h1>
          <p className="lede">Everything below is stored on-chain. Changing it later needs the group&apos;s approval, and the agent can never change it.</p>
        </div>
      </section>

      <div className="grid-2">
        <div className="stack">
          <div className="card form">
            <h2>Who&apos;s in</h2>
            <label>
              <span>Pot name</span>
              <input className="field" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} />
            </label>
            <label>
              <span>Other members&apos; wallet addresses (you&apos;re added automatically)</span>
              <textarea className="field" rows={3} placeholder="0x… one per line" value={others} onChange={(e) => setOthers(e.target.value)} />
            </label>
            <label>
              <span>
                Approvals needed for a group decision: <strong>{t}</strong> of {n || 1}
              </span>
              <input type="range" min={1} max={Math.max(1, n)} value={t} onChange={(e) => setThreshold(Number(e.target.value))} />
            </label>
          </div>

          <div className="card form">
            <h2>Where the agent may pay</h2>
            <p className="sub">The agent pays these on its own, inside the caps. Paying anyone else always needs a vote.</p>
            <div className="merchant-picks">
              {directory.map((m) => {
                const on = picked.some((p) => sameAddress(p, m.address));
                return (
                  <button
                    type="button"
                    key={m.address}
                    className="merchant-pick"
                    aria-pressed={on}
                    onClick={() => setPicked(on ? picked.filter((p) => !sameAddress(p, m.address)) : [...picked, m.address])}
                  >
                    <strong>{m.name}</strong>
                    <span>{m.category}</span>
                  </button>
                );
              })}
            </div>
            <label>
              <span>Other merchant addresses (optional)</span>
              <input className="field" placeholder="0x…" value={custom} onChange={(e) => setCustom(e.target.value)} />
            </label>
          </div>
        </div>

        <div className="stack">
          <div className="card form">
            <h2>The agent&apos;s limits</h2>
            <label className="toggle">
              <input type="checkbox" checked={useAgent} onChange={(e) => setUseAgent(e.target.checked)} />
              <span>
                Give this pot an AI agent{" "}
                {agentInfo.data?.agent ? <code className="fine">{short(agentInfo.data.agent)}</code> : <span className="fine">(not available on this network)</span>}
              </span>
            </label>
            <div className="two">
              <label>
                <span>Max per payment (tUSD8)</span>
                <input className="field" inputMode="decimal" value={perTx} onChange={(e) => setPerTx(e.target.value)} />
              </label>
              <label>
                <span>Agent budget per day (tUSD8)</span>
                <input className="field" inputMode="decimal" value={daily} onChange={(e) => setDaily(e.target.value)} />
              </label>
            </div>
            <div className="two">
              <label>
                <span>Pot ends in (days)</span>
                <input className="field" type="number" min={1} max={365} value={days} onChange={(e) => setDays(Number(e.target.value))} />
              </label>
              <label>
                <span>Agent session expires in (days)</span>
                <input className="field" type="number" min={1} max={days} value={agentDays} onChange={(e) => setAgentDays(Number(e.target.value))} />
              </label>
            </div>
          </div>

          <div className="card info">
            <h2>In plain words</h2>
            <ul>
              <li>
                {n} member{n === 1 ? "" : "s"}. Any {t} can approve a payment, a rule change, or closing early.
              </li>
              <li>
                {agent ? (
                  <>
                    The agent may pay {merchants.length} merchant{merchants.length === 1 ? "" : "s"} up to {perTx || 0} tUSD8 each, {daily || 0} tUSD8 a day in
                    total, for {agentDays} days.
                  </>
                ) : (
                  "No agent: every payment is a group vote."
                )}
              </li>
              <li>Any single member can pause the agent instantly.</li>
              <li>After {days} days anyone can close the pot, and everyone gets back their share of what&apos;s left.</li>
            </ul>
          </div>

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
        </div>
      </div>
    </main>
  );
}
