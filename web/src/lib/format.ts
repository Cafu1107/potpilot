import { formatUnits, type Address } from "viem";
import { merchantName } from "./merchants";

export const DECIMALS = 6;

export function short(a: string): string {
  return a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a;
}

/** 12.5 → "12.50". Amounts are tUSD8 with 6 decimals. */
export function money(v: bigint | undefined, symbol = "tUSD8"): string {
  if (v === undefined) return "—";
  const n = Number(formatUnits(v, DECIMALS));
  return `${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${symbol}`;
}

export function who(address: string, me?: string): string {
  if (me && address.toLowerCase() === me.toLowerCase()) return "You";
  return merchantName(address) ?? short(address);
}

export function when(seconds: bigint | number): string {
  const d = new Date(Number(seconds) * 1000);
  return d.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
}

export function timeLeft(seconds: bigint | number, nowMs = Date.now()): string {
  const s = Number(seconds) - Math.floor(nowMs / 1000);
  if (s <= 0) return "ended";
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  if (d > 0) return `${d}d ${h}h left`;
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m left` : `${m}m left`;
}

export const sameAddress = (a?: string, b?: string) => Boolean(a && b && a.toLowerCase() === b.toLowerCase());

export type { Address };
