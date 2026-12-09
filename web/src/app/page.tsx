"use client";

import { links } from "@aevum-kit/aevum";
import { ConnectButton } from "@rainbow-me/rainbowkit";
import Link from "next/link";
import type { Address } from "viem";
import { formatEther } from "viem";
import { useAccount, useBalance, useReadContract, useReadContracts } from "wagmi";
import { useTokenBalance } from "@/components/useToken";
import { potAbi, potFactoryAbi } from "@/lib/abi";
import { money, timeLeft } from "@/lib/format";
import { useNetwork } from "@/lib/network";
import { repoUrl } from "@/lib/env";
import { AgentDemo } from "@/components/AgentDemo";
import { ArrowsCounterClockwise, GasPump, Pause, ShieldCheck, UsersThree } from "@phosphor-icons/react";

export default function Home() {
  const { net } = useNetwork();
  const { address, isConnected, chainId } = useAccount();
  const onChain = isConnected && chainId === net.chain.id;

  const pots = useReadContract({
    address: net.factory,
    abi: potFactoryAbi,
    functionName: "potsOf",
    args: address ? [address] : undefined,
    chainId: net.chain.id,
    query: { enabled: Boolean(net.factory && address), refetchInterval: 8000 },
  });
  const list = ((pots.data ?? []) as Address[]).slice().reverse();

  return (
    <main className="shell home">
      <section className="hero-split">
        <div className="hero-copy">
          <h1>
            Group money, spent by an agent that <em>follows your rules.</em>
          </h1>
          <p className="lede">Pool tUSD8 with friends and ask for payments in plain words. The smart contract enforces every limit, even on the AI.</p>
          <div className="hero-ctas">
            {isConnected ? (
              <Link className="btn big" href="/new">
                Create a pot
              </Link>
            ) : (
              <ConnectButton label="Connect wallet" />
            )}
            <Link className="btn big ghost" href="/arena">
              Watch it live, no wallet
            </Link>
          </div>
          <p className="fine hero-note">
            The <Link href="/arena">live arena</Link> runs a real pot on Aevum testnet with bot members and three attacks. <Link href="/how">How it works</Link>
          </p>
        </div>
        <AgentDemo />
      </section>

      {isConnected && <SetupStrip onChain={onChain} />}

      {isConnected && (
        <section className="stack">
          <div className="section-head">
            <h2>Your pots</h2>
            {list.length > 0 && (
              <Link className="btn small secondary" href="/new">
                New pot
              </Link>
            )}
          </div>
          {!net.factory ? (
            <div className="notice warn">
              <strong>No PotFactory on {net.label} yet.</strong>
              <span>Deploy it (see the README), then set NEXT_PUBLIC_FACTORY_{net.key.toUpperCase()} in web/.env.local.</span>
            </div>
          ) : pots.isLoading ? (
            <div className="pot-grid">
              <div className="card skeleton" />
              <div className="card skeleton" />
            </div>
          ) : list.length === 0 ? (
            <div className="card empty">
              <p>You&apos;re not in any pot yet.</p>
              <p className="fine" style={{ marginTop: 6 }}>
                Create one and add your friends&apos; wallet addresses, or ask a friend to add yours.
              </p>
            </div>
          ) : (
            <PotList pots={list} />
          )}
        </section>
      )}

      <section className="guarantees" aria-labelledby="g-title">
        <h2 id="g-title">The agent is useful. The contract is in charge.</h2>
        <div className="bento">
          <article className="cell wide tint">
            <ShieldCheck size={26} weight="duotone" />
            <h3>Limits live on-chain</h3>
            <p>Per-payment cap, daily budget and allowed merchants are stored in the pot. A confused or tricked model still can&apos;t go past them.</p>
          </article>
          <article className="cell">
            <UsersThree size={26} weight="duotone" />
            <h3>Bigger means a vote</h3>
            <p>Over a cap or to someone new, the agent can only open a proposal.</p>
          </article>
          <article className="cell">
            <Pause size={26} weight="duotone" />
            <h3>One tap to pause</h3>
            <p>Any member can stop the agent at once. Restarting it takes a vote.</p>
          </article>
          <article className="cell">
            <GasPump size={26} weight="duotone" />
            <h3>Gasless deposits</h3>
            <p>Sign once with EIP-3009. A relayer pays the gas.</p>
          </article>
          <article className="cell wide accent">
            <ArrowsCounterClockwise size={26} weight="duotone" />
            <h3>Fair refunds</h3>
            <p>When the pot ends, everyone takes back their share of what&apos;s left, in proportion to what they put in.</p>
          </article>
        </div>
      </section>

      <LiveStrip />
    </main>
  );
}

function LiveStrip() {
  const { net } = useNetwork();
  const count = useReadContract({ address: net.factory, abi: potFactoryAbi, functionName: "potCount", chainId: net.chain.id, query: { enabled: Boolean(net.factory) } });
  if (!net.factory) return null;
  return (
    <section className="live">
      <div>
        <h2>Live on {net.chain.name}</h2>
        <p className="fine">Every pot, payment and vote is a real transaction you can open in the explorer.</p>
      </div>
      <dl className="live-stats">
        <div>
          <dt>Pots created</dt>
          <dd className="num">{count.data !== undefined ? String(count.data) : "…"}</dd>
        </div>
        <div>
          <dt>Factory</dt>
          <dd>
            <a href={`${net.chain.blockExplorers?.default.url}/address/${net.factory}`} target="_blank" rel="noreferrer" className="mono">
              {net.factory.slice(0, 6)}…{net.factory.slice(-4)}
            </a>
          </dd>
        </div>
        <div>
          <dt>Source</dt>
          <dd>
            <a href={repoUrl} target="_blank" rel="noreferrer">
              GitHub
            </a>
          </dd>
        </div>
      </dl>
    </section>
  );
}

function PotList({ pots }: { pots: Address[] }) {
  const { net } = useNetwork();
  const fields = ["name", "balance", "members", "paused", "closed", "endsAt"] as const;
  const q = useReadContracts({
    contracts: pots.flatMap((p) => fields.map((functionName) => ({ address: p, abi: potAbi, functionName, chainId: net.chain.id }))),
    query: { refetchInterval: 8000 },
  });
  return (
    <div className="pot-grid">
      {pots.map((p, i) => {
        const r = (k: number) => q.data?.[i * fields.length + k]?.result;
        const paused = r(3) as boolean | undefined;
        const closed = r(4) as boolean | undefined;
        return (
          <Link key={p} href={`/pot/${p}`} className="card pot-card">
            <div className="pot-card-top">
              <h3>{(r(0) as string) ?? "…"}</h3>
              {closed ? <span className="status-pill">Closed</span> : paused ? <span className="status-pill warn">Paused</span> : <span className="status-pill good">Active</span>}
            </div>
            <div className="pot-card-amount">{money(r(1) as bigint | undefined)}</div>
            <p className="fine">
              {((r(2) as Address[] | undefined) ?? []).length} members · {r(5) ? timeLeft(r(5) as bigint) : "…"}
            </p>
          </Link>
        );
      })}
    </div>
  );
}

function SetupStrip({ onChain }: { onChain: boolean }) {
  const { net, select } = useNetwork();
  const { address } = useAccount();
  const gas = useBalance({ address, chainId: net.chain.id, query: { enabled: onChain, refetchInterval: 10000 } });
  const tusd = useTokenBalance(onChain ? address : undefined);
  const lowGas = onChain && gas.data && gas.data.value === 0n;
  const noToken = onChain && tusd.data === 0n;
  if (!onChain) {
    return (
      <div className="notice warn">
        <div className="row-between">
          <span>
            Your wallet is on another network. PotPilot runs on <strong>{net.chain.name}</strong>.
          </span>
          <button className="btn small warn" onClick={() => select(net.key)}>
            Switch network
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="setup-strip">
      <span className="pill">
        <span className={`dot ${lowGas ? "bad" : ""}`} /> {gas.data ? `${Number(formatEther(gas.data.value)).toFixed(3)} ${net.chain.nativeCurrency.symbol}` : "…"} for gas
      </span>
      <span className="pill">
        <span className={`dot ${noToken ? "bad" : ""}`} /> {money(tusd.data as bigint | undefined)} in your wallet
      </span>
      {(lowGas || noToken) &&
        (net.key === "aevum" ? (
          <span className="fine">
            Need test tokens? In the QDay Discord run <code>/faucet</code> with your address (1 tQDAY + 5 tUSD8), or use the{" "}
            <a href={links.faucetWeb} target="_blank" rel="noreferrer">
              web faucet
            </a>
            .
          </span>
        ) : (
          <span className="fine">On the local fork, fund yourself with the deal script in the README.</span>
        ))}
    </div>
  );
}
