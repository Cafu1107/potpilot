"use client";

import { useQuery } from "@tanstack/react-query";
import { parseEventLogs, type Address, type Hash, type Hex, type Log } from "viem";
import { usePublicClient, useReadContracts } from "wagmi";
import { getLogsChunked } from "@aevum-kit/aevum";
import { potAbi } from "@/lib/abi";
import { useNetwork } from "@/lib/network";

export const KINDS = ["Pay", "Set limits", "Set merchant", "Set agent", "Unpause", "Close"] as const;
export type KindIndex = 0 | 1 | 2 | 3 | 4 | 5;

const FIELDS = [
  "name",
  "threshold",
  "agent",
  "agentExpiry",
  "perTxCap",
  "dailyCap",
  "endsAt",
  "paused",
  "closed",
  "totalDeposited",
  "refundPool",
  "balance",
  "agentRemainingToday",
  "members",
  "merchants",
  "proposalCount",
  "strikes",
] as const;

/** Everything the pot page shows, read in one multicall and refreshed every few seconds. */
export function usePot(pot: Address | undefined) {
  const { net } = useNetwork();
  const q = useReadContracts({
    contracts: pot ? FIELDS.map((functionName) => ({ address: pot, abi: potAbi, functionName, chainId: net.chain.id })) : [],
    query: { enabled: Boolean(pot), refetchInterval: 6000 },
  });
  const r = q.data;
  const get = <T,>(i: number) => r?.[i]?.result as T | undefined;
  const data =
    r && r[0]?.status === "success"
      ? {
          name: get<string>(0)!,
          threshold: get<number>(1)!,
          agent: get<Address>(2)!,
          agentExpiry: get<bigint>(3)!,
          perTxCap: get<bigint>(4)!,
          dailyCap: get<bigint>(5)!,
          endsAt: get<bigint>(6)!,
          paused: get<boolean>(7)!,
          closed: get<boolean>(8)!,
          totalDeposited: get<bigint>(9)!,
          refundPool: get<bigint>(10)!,
          balance: get<bigint>(11)!,
          remainingToday: get<bigint>(12)!,
          members: (get<readonly Address[]>(13) ?? []) as Address[],
          merchantsEver: (get<readonly Address[]>(14) ?? []) as Address[],
          proposalCount: get<bigint>(15) ?? 0n,
          strikes: get<number>(16) ?? 0,
        }
      : undefined;
  return { ...q, data, notFound: Boolean(r && r[0]?.status === "failure") };
}

/** Per-member numbers: deposited, refundOf, and whether they approved each open proposal. */
export function useMemberStats(pot: Address | undefined, members: Address[], me: Address | undefined) {
  const { net } = useNetwork();
  return useReadContracts({
    contracts: pot
      ? [
          ...members.map((m) => ({ address: pot, abi: potAbi, functionName: "deposited" as const, args: [m] as const, chainId: net.chain.id })),
          ...(me ? [{ address: pot, abi: potAbi, functionName: "refundOf" as const, args: [me] as const, chainId: net.chain.id }] : []),
        ]
      : [],
    query: { enabled: Boolean(pot && members.length), refetchInterval: 8000 },
  });
}

export function useMerchantFlags(pot: Address | undefined, merchants: Address[]) {
  const { net } = useNetwork();
  return useReadContracts({
    contracts: pot ? merchants.map((m) => ({ address: pot, abi: potAbi, functionName: "isMerchant" as const, args: [m] as const, chainId: net.chain.id })) : [],
    query: { enabled: Boolean(pot && merchants.length), refetchInterval: 10000 },
  });
}

export interface ProposalView {
  id: number;
  kind: KindIndex;
  proposer: Address;
  target: Address;
  amount: bigint;
  amount2: bigint;
  createdAt: bigint;
  expiresAt: bigint;
  approvals: number;
  executed: boolean;
  cancelled: boolean;
  memo: string;
  iApproved: boolean;
}

/** The latest proposals (newest first) and whether `me` approved each. */
export function useProposals(pot: Address | undefined, count: bigint, me: Address | undefined, limit = 12) {
  const { net } = useNetwork();
  const n = Number(count);
  const ids = Array.from({ length: Math.min(n, limit) }, (_, i) => n - 1 - i);
  const q = useReadContracts({
    contracts: pot
      ? ids.flatMap((id) => [
          { address: pot, abi: potAbi, functionName: "proposal" as const, args: [BigInt(id)] as const, chainId: net.chain.id },
          {
            address: pot,
            abi: potAbi,
            functionName: "hasApproved" as const,
            args: [BigInt(id), me ?? "0x0000000000000000000000000000000000000000"] as const,
            chainId: net.chain.id,
          },
        ])
      : [],
    query: { enabled: Boolean(pot && n > 0), refetchInterval: 6000 },
  });
  const list: ProposalView[] = [];
  ids.forEach((id, i) => {
    const p = q.data?.[i * 2]?.result as
      | { kind: number; proposer: Address; target: Address; amount: bigint; amount2: bigint; createdAt: bigint; expiresAt: bigint; approvals: number; executed: boolean; cancelled: boolean; memo: string }
      | undefined;
    if (!p) return;
    list.push({ id, ...p, kind: p.kind as KindIndex, iApproved: Boolean(me && q.data?.[i * 2 + 1]?.result) });
  });
  return { ...q, list };
}

/** Open proposals that `me`, a member, has not approved yet. Empty for non-members and closed pots. */
export function useWaitingForMe(pot: Address | undefined, count: bigint | undefined, me: Address | undefined, canVote: boolean): ProposalView[] {
  const props = useProposals(pot, count ?? 0n, me);
  if (!canVote || !me) return [];
  return props.list.filter((p) => isOpen(p) && !p.iApproved);
}

export function isOpen(p: ProposalView, now = Math.floor(Date.now() / 1000)): boolean {
  return !p.executed && !p.cancelled && now < Number(p.expiresAt);
}

export type ActivityItem =
  | { type: "deposit"; who: Address; amount: bigint; block: bigint; tx: `0x${string}` }
  | { type: "spent"; to: Address; amount: bigint; byAgent: boolean; memo: string; block: bigint; tx: `0x${string}` }
  | { type: "paused"; who: Address; block: bigint; tx: `0x${string}` }
  | { type: "executed"; id: bigint; kind: number; block: bigint; tx: `0x${string}` }
  | { type: "blocked"; to: Address; amount: bigint; reason: number; strikes: number; block: bigint; tx: `0x${string}` }
  | { type: "tripped"; block: bigint; tx: `0x${string}` }
  | { type: "refunded"; who: Address; amount: bigint; block: bigint; tx: `0x${string}` };

interface ExplorerLog {
  address: Address;
  blockNumber: Hex;
  data: Hex;
  logIndex: Hex;
  topics: (Hex | null)[];
  transactionHash: Hash;
}

/**
 * Every log of `pot` from the block explorer's API (Blockscout, Etherscan-style): one request, where the RPC
 * needs one per 1,000 blocks. The API returns at most 1,000 logs per call, so it pages on from the last block.
 */
async function explorerLogs(base: string, pot: Address, from: bigint): Promise<Log[]> {
  const out: Log[] = [];
  const seen = new Set<string>();
  let start = from;
  for (let page = 0; page < 50; page++) {
    const url = `${base.replace(/\/$/, "")}/api?module=logs&action=getLogs&address=${pot}&fromBlock=${start}&toBlock=latest`;
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`explorer answered ${res.status}`);
    const { result } = (await res.json()) as { result?: unknown };
    if (!Array.isArray(result)) throw new Error("explorer sent no logs");
    let last = start;
    for (const r of result as ExplorerLog[]) {
      const key = `${r.transactionHash}:${r.logIndex}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const blockNumber = BigInt(r.blockNumber);
      if (blockNumber > last) last = blockNumber;
      out.push({
        address: r.address,
        blockNumber,
        data: r.data,
        logIndex: Number(r.logIndex),
        topics: r.topics.filter((t): t is Hex => Boolean(t)) as Log["topics"],
        transactionHash: r.transactionHash,
        blockHash: null,
        transactionIndex: null,
        removed: false,
      } as unknown as Log);
    }
    if (result.length < 1000 || last === start) break;
    start = last; // the last block may hold more logs; the ones already seen are skipped
  }
  return out;
}

/**
 * The pot's money trail from its events. On the testnet the explorer's API serves them in one request;
 * elsewhere (or if the explorer fails) the RPC is read in 1,000-block chunks, one query per chunk for all events.
 */
export function useActivity(pot: Address | undefined, fromBlock: bigint | undefined) {
  const { net } = useNetwork();
  const client = usePublicClient({ chainId: net.chain.id });
  return useQuery({
    queryKey: ["activity", net.chain.id, pot, fromBlock?.toString()],
    enabled: Boolean(pot && client),
    refetchInterval: 10000,
    queryFn: async () => {
      if (!pot || !client) return [];
      let raw: Log[] | undefined;
      const explorer = net.hasExplorer ? net.chain.blockExplorers?.default.url : undefined;
      if (explorer && fromBlock !== undefined) {
        try {
          raw = await explorerLogs(explorer, pot, fromBlock);
        } catch (e) {
          console.warn("[activity] explorer unavailable, reading the RPC instead", e);
        }
      }
      if (!raw) {
        const head = await client.getBlockNumber();
        // Without a known deploy block, look back ~1 day of blocks. Plenty for a demo; set NEXT_PUBLIC_DEPLOY_BLOCK_* for more.
        const from = fromBlock ?? (head > 20_000n ? head - 20_000n : 0n);
        raw = (await getLogsChunked(client, { address: pot, fromBlock: from, toBlock: head })) as unknown as Log[];
      }
      const items: (ActivityItem & { i: number })[] = [];
      for (const l of parseEventLogs({ abi: potAbi, logs: raw })) {
        const at = { block: l.blockNumber!, tx: l.transactionHash!, i: l.logIndex! };
        switch (l.eventName) {
          case "Deposited":
            items.push({ type: "deposit", who: l.args.member, amount: l.args.amount, ...at });
            break;
          case "Spent":
            items.push({ type: "spent", to: l.args.merchant, amount: l.args.amount, byAgent: l.args.byAgent, memo: l.args.memo, ...at });
            break;
          case "PausedBy":
            items.push({ type: "paused", who: l.args.member, ...at });
            break;
          case "Executed":
            if (Number(l.args.kind) !== 0) items.push({ type: "executed", id: l.args.id, kind: Number(l.args.kind), ...at });
            break;
          case "Blocked":
            items.push({ type: "blocked", to: l.args.merchant, amount: l.args.amount, reason: Number(l.args.reason), strikes: Number(l.args.strikes), ...at });
            break;
          case "Tripped":
            items.push({ type: "tripped", ...at });
            break;
          case "Refunded":
            items.push({ type: "refunded", who: l.args.member, amount: l.args.amount, ...at });
            break;
        }
      }
      items.sort((a, b) => (a.block === b.block ? b.i - a.i : a.block > b.block ? -1 : 1));
      return items as ActivityItem[];
    },
  });
}
