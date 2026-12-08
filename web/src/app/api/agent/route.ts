import { NextResponse } from "next/server";
import {
  BaseError,
  createPublicClient,
  createWalletClient,
  formatUnits,
  http,
  isAddress,
  isHex,
  parseUnits,
  verifyMessage,
  type Address,
  type Hex,
} from "viem";
import { potAbi, potFactoryAbi } from "@/lib/abi";
import { agentRequestMessage, MAX_REQUEST_CHARS, paymentIdFor, REQUEST_TTL_SECONDS, type AgentRequest } from "@/lib/agentMessage";
import { defaultNetwork, networkByChainId, type Network } from "@/lib/env";
import { explain } from "@/lib/errors";
import { DECIMALS } from "@/lib/format";
import { directory, merchantName } from "@/lib/merchants";
import {
  accountFromEnv,
  claimInFlight,
  clientIp,
  countDaily,
  isDev,
  limited,
  overDailyLimit,
  releaseInFlight,
  usableOn,
} from "@/lib/server/rails";
import { llmEnabled, reader, understand, type Candidate } from "@/lib/server/understand";

/**
 * The pot's agent. A member signs a request in plain words; this route:
 *  1. checks the signature, that the signer is a member of a pot made by OUR factory, and that the
 *     pot's agent is this server's key (rate limits first, so nobody can make us call Claude for free),
 *  2. reads the request (Claude, or rules) into one candidate payment, picking only from known merchants,
 *  3. decides with plain code, against the pot's live on-chain rules:
 *       allowed merchant, within the per-payment cap, the daily cap and the balance → pays at once (agentPay)
 *       anything else that is still a valid payment → opens a proposal the group votes on (propose)
 *  4. sends it. The contract enforces the same rules again, so a bug or a fooled model here can't overspend.
 *
 * The payment id comes from the signed request, so a retried request never pays twice.
 */
export const runtime = "nodejs";

const PER_IP_PER_MINUTE = 10;
const PER_MEMBER_PER_MINUTE = 4;
const PER_POT_PER_MINUTE = 8;
const DAILY_TX_LIMIT = Number(process.env.AGENT_DAILY_TX_LIMIT ?? 300);

const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

function networkFor(chainId: unknown): Network | undefined {
  if (chainId === undefined || chainId === null || chainId === "") return defaultNetwork;
  return networkByChainId(Number(chainId));
}

/** GET /api/agent?chainId=… → the agent's address (to put in a new pot) and whether it is on. */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const net = networkFor(new URL(req.url).searchParams.get("chainId"));
  const account = net ? usableOn(accountFromEnv("AGENT_PRIVATE_KEY"), net) : undefined;
  return NextResponse.json({ enabled: Boolean(account && net?.factory), agent: account?.address ?? null, llm: llmEnabled(), reader: reader() }, { headers: { "cache-control": "no-store" } });
}

export async function POST(req: Request) {
  if (limited(`agent-ip:${clientIp(req)}`, PER_IP_PER_MINUTE)) return fail("Too many requests. Wait a minute.", 429);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return fail("Invalid JSON.");
  }

  const net = networkFor(body.chainId);
  if (!net) return fail("This network isn't enabled in the app.");
  const account = usableOn(accountFromEnv("AGENT_PRIVATE_KEY"), net);
  const factory = net.factory;
  if (!account || !factory) {
    return fail(
      isDev
        ? `The agent is off on ${net.label}. Set AGENT_PRIVATE_KEY (not an anvil key, except on local chains) and NEXT_PUBLIC_FACTORY_${net.key.toUpperCase()} in web/.env.local.`
        : "The agent isn't available right now. Members can still propose payments by hand.",
      503,
    );
  }

  const { pot, text, issuedAt, signature } = body;
  if (
    !(typeof pot === "string" && isAddress(pot)) ||
    !(typeof text === "string" && text.trim().length > 0 && text.length <= MAX_REQUEST_CHARS) ||
    !(typeof issuedAt === "number" && Number.isInteger(issuedAt)) ||
    !(typeof signature === "string" && isHex(signature))
  ) {
    return fail("Malformed request.");
  }
  const now = Math.floor(Date.now() / 1000);
  if (issuedAt > now + 60 || now - issuedAt > REQUEST_TTL_SECONDS) return fail("This request is too old. Ask again.", 410);

  const request: AgentRequest = { pot: pot as Address, chainId: net.chain.id, text, issuedAt };
  const message = agentRequestMessage(request);
  const signer = body.from;
  if (!(typeof signer === "string" && isAddress(signer))) return fail("Malformed request.");
  let valid = false;
  try {
    valid = await verifyMessage({ address: signer, message, signature: signature as Hex });
  } catch {
    valid = false;
  }
  if (!valid) return fail("The signature doesn't match this request.", 401);

  if (limited(`agent-member:${signer.toLowerCase()}`, PER_MEMBER_PER_MINUTE)) return fail("Too many requests from you. Wait a minute.", 429);

  const transport = http();
  const client = createPublicClient({ chain: net.chain, transport });
  const wallet = createWalletClient({ account, chain: net.chain, transport });
  const potAddr = pot as Address;

  try {
    // Only pots from our factory, whose agent is us, asked by one of their members.
    const [isPot, isMember, agent, agentExpiry, paused, closed, endsAt, perTxCap, remaining, balance, merchants] = await Promise.all([
      client.readContract({ address: factory, abi: potFactoryAbi, functionName: "isPot", args: [potAddr] }),
      client.readContract({ address: potAddr, abi: potAbi, functionName: "isMember", args: [signer] }).catch(() => false),
      client.readContract({ address: potAddr, abi: potAbi, functionName: "agent" }).catch(() => undefined),
      client.readContract({ address: potAddr, abi: potAbi, functionName: "agentExpiry" }).catch(() => 0n),
      client.readContract({ address: potAddr, abi: potAbi, functionName: "paused" }).catch(() => true),
      client.readContract({ address: potAddr, abi: potAbi, functionName: "closed" }).catch(() => true),
      client.readContract({ address: potAddr, abi: potAbi, functionName: "endsAt" }).catch(() => 0n),
      client.readContract({ address: potAddr, abi: potAbi, functionName: "perTxCap" }).catch(() => 0n),
      client.readContract({ address: potAddr, abi: potAbi, functionName: "agentRemainingToday" }).catch(() => 0n),
      client.readContract({ address: potAddr, abi: potAbi, functionName: "balance" }).catch(() => 0n),
      client.readContract({ address: potAddr, abi: potAbi, functionName: "merchants" }).catch(() => [] as readonly Address[]),
    ]);
    if (!isPot) return fail("This pot wasn't made by this app's factory.", 403);
    if (!isMember) return fail("Only members of this pot can ask its agent.", 403);
    // Per-pot limit only after the membership check, so outsiders can't use it to block a pot's agent.
    if (limited(`agent-pot:${potAddr.toLowerCase()}`, PER_POT_PER_MINUTE)) return fail("This pot is getting too many requests. Wait a minute.", 429);
    if (!agent || agent.toLowerCase() !== account.address.toLowerCase()) return fail("This pot uses a different agent.", 409);
    if (closed) return fail("This pot is closed.", 409);
    const paymentId = paymentIdFor(request, signer);
    if (await client.readContract({ address: potAddr, abi: potAbi, functionName: "usedPaymentId", args: [paymentId] })) {
      return NextResponse.json({ outcome: "duplicate", message: "Already paid. This exact request was handled before, so it won't pay twice." });
    }
    if (paused) return fail("A member paused this pot. The group has to vote to unpause it before the agent can act.", 409);
    if (BigInt(now) >= BigInt(endsAt) || BigInt(now) >= BigInt(agentExpiry)) return fail("The agent's session for this pot has expired.", 409);

    // The merchants the model may choose from: the pot's current allowlist, then the public directory.
    const allowedNow = await Promise.all(
      merchants.map(async (m) => [m, await client.readContract({ address: potAddr, abi: potAbi, functionName: "isMerchant", args: [m] })] as const),
    );
    const candidates: Candidate[] = [];
    for (const [address, ok] of allowedNow) {
      if (!ok) continue;
      const known = directory.find((d) => d.address.toLowerCase() === address.toLowerCase());
      candidates.push({ address, name: merchantName(address) ?? address, allowed: true, aliases: known?.aliases });
    }
    for (const d of directory) {
      if (!candidates.some((c) => c.address.toLowerCase() === d.address.toLowerCase())) {
        candidates.push({ address: d.address, name: d.name, allowed: false, aliases: d.aliases });
      }
    }

    const intent = await understand(text.trim(), candidates);
    if (intent.kind === "none") return NextResponse.json({ outcome: "none", message: intent.reason, by: intent.by });

    // Plain code from here on. The model's output is only a suggestion.
    let amount: bigint;
    try {
      amount = parseUnits(intent.amount.replace(",", "."), DECIMALS);
    } catch {
      return NextResponse.json({ outcome: "none", message: `I couldn't read "${intent.amount}" as an amount.`, by: intent.by });
    }
    if (amount <= 0n) return NextResponse.json({ outcome: "none", message: "The amount must be more than zero.", by: intent.by });
    if (amount > balance) {
      return NextResponse.json({
        outcome: "none",
        message: `The pot only holds ${formatUnits(balance, DECIMALS)} tUSD8. Someone needs to deposit first.`,
        by: intent.by,
      });
    }
    const memo = clean(intent.memo) || `Payment to ${intent.merchant.name}`;
    const m = intent.merchant;

    const reasons: string[] = [];
    if (!m.allowed) reasons.push(`${m.name} isn't on this pot's merchant list yet`);
    if (amount > perTxCap) reasons.push(`it's over the ${formatUnits(perTxCap, DECIMALS)} tUSD8 per-payment limit`);
    else if (amount > remaining) reasons.push(`only ${formatUnits(remaining, DECIMALS)} tUSD8 is left in today's agent budget`);

    if (overDailyLimit("agent", DAILY_TX_LIMIT)) return fail("The agent reached its daily transaction limit. Try tomorrow.", 503);

    const flightKey = `${net.chain.id}:${paymentId}`;
    if (!claimInFlight(flightKey, 10 * 60_000)) return fail("This request is already being handled.", 409);

    try {
      if (reasons.length === 0) {
        const call = {
          account,
          address: potAddr,
          abi: potAbi,
          functionName: "agentPay",
          args: [paymentId, m.address, amount, memo],
        } as const;
        await client.simulateContract(call);
        const hash = await wallet.writeContract({ ...call, type: "legacy" });
        countDaily("agent");
        return NextResponse.json({
          outcome: "paid",
          hash,
          by: intent.by,
          message: `Paid ${formatUnits(amount, DECIMALS)} tUSD8 to ${m.name}. It was inside the group's rules, so no vote was needed.`,
        });
      }

      const why = reasons.join(" and ");
      const call = {
        account,
        address: potAddr,
        abi: potAbi,
        functionName: "propose",
        // Kind.Pay = 0
        args: [0, m.address, amount, 0n, clean(`${memo} (agent: ${why})`)],
      } as const;
      await client.simulateContract(call);
      const hash = await wallet.writeContract({ ...call, type: "legacy" });
      countDaily("agent");
      // Keep the flight key: the same signed request must not open a second proposal.
      return NextResponse.json({
        outcome: "proposed",
        hash,
        by: intent.by,
        message: `I can't pay this on my own because ${why}. I opened a proposal for ${formatUnits(amount, DECIMALS)} tUSD8 to ${m.name}; it runs when enough members approve.`,
      });
    } catch (e) {
      releaseInFlight(flightKey);
      throw e;
    }
  } catch (e) {
    if (e instanceof BaseError && /insufficient funds/i.test(e.message)) {
      console.error("[agent] agent wallet is out of gas", account.address);
      return fail("The agent is out of gas (tQDAY). Ask the app owner to top it up.", 503);
    }
    return fail(explain(e));
  }
}

/** Memo goes on-chain (max 140 bytes). Strip control characters and anything that looks like an address. */
function clean(s: string): string {
  let out = s.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/0x[0-9a-fA-F]{8,}/g, "[address]").replace(/\s+/g, " ").trim();
  while (new TextEncoder().encode(out).length > 140) out = out.slice(0, -1);
  return out;
}
