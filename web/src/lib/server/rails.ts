import "server-only";
import { isHex, type Hex } from "viem";
import { nonceManager, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { aevumFork, isAnvilAccount, localAnvil } from "@aevum-kit/aevum";
import type { Network } from "@/lib/env";

/**
 * Shared safety rails for the two server routes that spend our gas (/api/relay and /api/agent).
 *
 * The limits live in this process's memory. That's fine for `next start` on one server. On serverless
 * hosts every instance has its own copy: move them to a shared store (Redis, a database) before you
 * rely on them there. The contract's own limits (caps, allowlist, expiry, payment ids) hold either way.
 */

export const LOCAL_CHAINS = new Set<number>([localAnvil.id, aevumFork.id]);
export const isDev = process.env.NODE_ENV !== "production";

const accounts = new Map<string, PrivateKeyAccount | null>();

/** One account per env var for the whole process, so viem's nonce manager can order concurrent sends. */
export function accountFromEnv(name: "RELAYER_PRIVATE_KEY" | "AGENT_PRIVATE_KEY"): PrivateKeyAccount | undefined {
  if (!accounts.has(name)) {
    const raw = process.env[name]?.trim();
    const key = (raw?.startsWith("0x") ? raw : `0x${raw ?? ""}`) as Hex;
    accounts.set(name, raw && isHex(key) && key.length === 66 ? privateKeyToAccount(key, { nonceManager }) : null);
  }
  return accounts.get(name) ?? undefined;
}

/** anvil's default keys are public. On a real network, bots would empty that account in seconds. */
export function usableOn(account: PrivateKeyAccount | undefined, net: Network): PrivateKeyAccount | undefined {
  if (!account) return undefined;
  if (isAnvilAccount(account.address) && !LOCAL_CHAINS.has(net.chain.id)) return undefined;
  return account;
}

const hits = new Map<string, number[]>();
/** True when `bucket` was hit more than `max` times in the last `windowMs`. */
export function limited(bucket: string, max: number, windowMs = 60_000): boolean {
  const now = Date.now();
  const recent = (hits.get(bucket) ?? []).filter((t) => now - t < windowMs);
  recent.push(now);
  hits.set(bucket, recent);
  if (hits.size > 10_000) {
    for (const [k, times] of hits) if (times.every((t) => now - t >= windowMs)) hits.delete(k);
  }
  return recent.length > max;
}

const daily = new Map<string, { day: string; count: number }>();
export function overDailyLimit(name: string, max: number): boolean {
  const today = new Date().toISOString().slice(0, 10);
  const d = daily.get(name);
  if (!d || d.day !== today) {
    daily.set(name, { day: today, count: 0 });
    return false;
  }
  return d.count >= max;
}
export function countDaily(name: string) {
  const today = new Date().toISOString().slice(0, 10);
  const d = daily.get(name);
  if (!d || d.day !== today) daily.set(name, { day: today, count: 1 });
  else d.count++;
}

const inFlight = new Map<string, number>();
export function claimInFlight(key: string, ttlMs = 120_000): boolean {
  const now = Date.now();
  for (const [k, t] of inFlight) if (now - t > ttlMs) inFlight.delete(k);
  if (inFlight.has(key)) return false;
  inFlight.set(key, now);
  return true;
}
export function releaseInFlight(key: string) {
  inFlight.delete(key);
}

/**
 * The caller's IP. Clients can write any X-Forwarded-For they like, so never trust its first entry.
 * Set TRUSTED_IP_HEADER to the header your host sets itself (Vercel: x-vercel-forwarded-for,
 * Cloudflare: cf-connecting-ip). Otherwise this takes the entry your own proxy appended last.
 */
export function clientIp(req: Request): string {
  const trusted = process.env.TRUSTED_IP_HEADER?.trim().toLowerCase();
  if (trusted) return req.headers.get(trusted)?.split(",")[0]?.trim() || "unknown";
  const xff = req.headers.get("x-forwarded-for");
  if (xff) return xff.split(",").at(-1)?.trim() || "unknown";
  return req.headers.get("x-real-ip")?.trim() || "unknown";
}
