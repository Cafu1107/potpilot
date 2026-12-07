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
    <main className="shell">
      <section className="hero">
        <p className="eyebrow">Group wallet · AI agent · Aevum testnet</p>
        <h1>
          Pool money with your group.
          <br />
          Let an AI agent spend it, <span className="accent-text">only by your rules.</span>
        </h1>
        <p className="lede">
          Friends, clubs and teams put tUSD8 into one pot. Ask the agent in plain words, like &ldquo;pay the museum 12 for our 4 tickets&rdquo;. Small
          payments to merchants the group approved go out at once. Anything bigger, or to someone new, becomes a proposal the group votes on. The
          limits live in the smart contract, so the agent can&apos;t talk its way around them.
        </p>
        <div className="row" style={{ marginTop: 22, gap: 12 }}>
          {isConnected ? (
            <Link className="btn big" href="/new">
              Create a pot
            </Link>
          ) : (
            <ConnectButton label="Connect wallet to start" />
          )}
          <Link className="btn big secondary" href="/how">
            How the rules are enforced
          </Link>
        </div>
      </section>

      <section className="trio" aria-label="How it works">
        <div className="card">
          <span className="step-num">1</span>
          <h2>Set the rules together</h2>
          <p className="sub">Members, how many approvals a decision needs, which merchants are allowed, a per-payment cap, a daily budget and an end date.</p>
        </div>
        <div className="card">
          <span className="step-num">2</span>
          <h2>Ask the agent</h2>
          <p className="sub">Any member writes a request and signs it. Inside the rules, the agent pays on its own. Outside them, it opens a vote.</p>
        </div>
        <div className="card">
          <span className="step-num">3</span>
          <h2>Stay in control</h2>
          <p className="sub">One member can pause the agent at any time. Every payment is on-chain. When the pot closes, what&apos;s left is refunded pro rata.</p>
        </div>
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
            <div className="card empty">Looking for your pots…</div>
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
    </main>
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
