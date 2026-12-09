"use client";

import { useQuery } from "@tanstack/react-query";
import type { Address } from "viem";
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

export type ActivityItem =
  | { type: "deposit"; who: Address; amount: bigint; block: bigint; tx: `0x${string}` }
  | { type: "spent"; to: Address; amount: bigint; byAgent: boolean; memo: string; block: bigint; tx: `0x${string}` }
  | { type: "paused"; who: Address; block: bigint; tx: `0x${string}` }
  | { type: "executed"; id: bigint; kind: number; block: bigint; tx: `0x${string}` }
  | { type: "blocked"; to: Address; amount: bigint; reason: number; strikes: number; block: bigint; tx: `0x${string}` }
  | { type: "tripped"; block: bigint; tx: `0x${string}` };

const ev = (name: string) => potAbi.find((x) => x.type === "event" && x.name === name)! as Extract<(typeof potAbi)[number], { type: "event" }>;

/** The pot's money trail from its events (Aevum allows 1,000 blocks per log query, so it's chunked). */
export function useActivity(pot: Address | undefined, fromBlock: bigint | undefined) {
  const { net } = useNetwork();
  const client = usePublicClient({ chainId: net.chain.id });
  return useQuery({
    queryKey: ["activity", net.chain.id, pot, fromBlock?.toString()],
    enabled: Boolean(pot && client),
    refetchInterval: 10000,
    queryFn: async () => {
      if (!pot || !client) return [];
      const head = await client.getBlockNumber();
      // Without a known deploy block, look back ~1 day of blocks. Plenty for a demo; set NEXT_PUBLIC_DEPLOY_BLOCK_* for more.
      const from = fromBlock ?? (head > 20_000n ? head - 20_000n : 0n);
      const [dep, spent, paused, executed, blocked, tripped] = await Promise.all([
        getLogsChunked(client, { address: pot, event: ev("Deposited") as never, fromBlock: from, toBlock: head }),
        getLogsChunked(client, { address: pot, event: ev("Spent") as never, fromBlock: from, toBlock: head }),
        getLogsChunked(client, { address: pot, event: ev("PausedBy") as never, fromBlock: from, toBlock: head }),
        getLogsChunked(client, { address: pot, event: ev("Executed") as never, fromBlock: from, toBlock: head }),
        getLogsChunked(client, { address: pot, event: ev("Blocked") as never, fromBlock: from, toBlock: head }),
        getLogsChunked(client, { address: pot, event: ev("Tripped") as never, fromBlock: from, toBlock: head }),
      ]);
      type L = { args: Record<string, unknown>; blockNumber: bigint; transactionHash: `0x${string}`; logIndex: number };
      const items: (ActivityItem & { i: number })[] = [];
      for (const l of dep as unknown as L[]) items.push({ type: "deposit", who: l.args.member as Address, amount: l.args.amount as bigint, block: l.blockNumber, tx: l.transactionHash, i: l.logIndex });
      for (const l of spent as unknown as L[])
        items.push({ type: "spent", to: l.args.merchant as Address, amount: l.args.amount as bigint, byAgent: l.args.byAgent as boolean, memo: l.args.memo as string, block: l.blockNumber, tx: l.transactionHash, i: l.logIndex });
      for (const l of paused as unknown as L[]) items.push({ type: "paused", who: l.args.member as Address, block: l.blockNumber, tx: l.transactionHash, i: l.logIndex });
      for (const l of executed as unknown as L[]) if (Number(l.args.kind) !== 0) items.push({ type: "executed", id: l.args.id as bigint, kind: Number(l.args.kind), block: l.blockNumber, tx: l.transactionHash, i: l.logIndex });
      for (const l of blocked as unknown as L[])
        items.push({ type: "blocked", to: l.args.merchant as Address, amount: l.args.amount as bigint, reason: Number(l.args.reason), strikes: Number(l.args.strikes), block: l.blockNumber, tx: l.transactionHash, i: l.logIndex });
      for (const l of tripped as unknown as L[]) items.push({ type: "tripped", block: l.blockNumber, tx: l.transactionHash, i: l.logIndex });
      items.sort((a, b) => (a.block === b.block ? b.i - a.i : a.block > b.block ? -1 : 1));
      return items as ActivityItem[];
    },
  });
}
