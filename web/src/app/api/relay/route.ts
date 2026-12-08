import { NextResponse } from "next/server";
import { BaseError, createPublicClient, createWalletClient, http, isAddress, isHex, parseSignature, type Address, type Hex } from "viem";
import { potAbi, potFactoryAbi } from "@/lib/abi";
import { defaultNetwork, networkByChainId, type Network } from "@/lib/env";
import { explain } from "@/lib/errors";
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

/**
 * Gasless deposits. A member signs an EIP-3009 ReceiveWithAuthorization to the pot; this route
 * submits Pot.depositWithAuthorization and pays the gas from RELAYER_PRIVATE_KEY.
 * (Adapted from the Aevum Starter Kit's checkout relayer.)
 *
 * Rails, in order: only pots from our factory and only depositWithAuthorization; only members;
 * a minimum deposit (no dust to burn our gas); a short signature window; simulated first, so a
 * bad or expired signature costs nothing; rate limits per IP and per member; a daily cap.
 */
export const runtime = "nodejs";

const MAX_WINDOW_SECONDS = 3600n;
const MIN_DEPOSIT = 100_000n; // 0.10 tUSD8
const PER_IP_PER_MINUTE = 10;
const PER_MEMBER_PER_MINUTE = 3;
const DAILY_TX_LIMIT = Number(process.env.RELAYER_DAILY_TX_LIMIT ?? 500);

const isUint = (v: unknown): v is string => typeof v === "string" && /^\d{1,78}$/.test(v);
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status });

function networkFor(chainId: unknown): Network | undefined {
  if (chainId === undefined || chainId === null || chainId === "") return defaultNetwork;
  return networkByChainId(Number(chainId));
}

/** GET /api/relay?chainId=… tells the app whether gasless deposits are available on that network. */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const net = networkFor(new URL(req.url).searchParams.get("chainId"));
  const account = net ? usableOn(accountFromEnv("RELAYER_PRIVATE_KEY"), net) : undefined;
  return NextResponse.json({ enabled: Boolean(account && net?.factory), relayer: account?.address ?? null }, { headers: { "cache-control": "no-store" } });
}

export async function POST(req: Request) {
  if (limited(`relay-ip:${clientIp(req)}`, PER_IP_PER_MINUTE)) return fail("Too many requests. Wait a minute.", 429);

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return fail("Invalid JSON.");
  }

  const net = networkFor(body.chainId);
  if (!net) return fail("This network isn't enabled in the app.");
  const account = usableOn(accountFromEnv("RELAYER_PRIVATE_KEY"), net);
  const factory = net.factory;
  if (!account || !factory) {
    return fail(
      isDev
        ? `Gasless deposits are off on ${net.label}. Set RELAYER_PRIVATE_KEY (not an anvil key, except on local chains) and NEXT_PUBLIC_FACTORY_${net.key.toUpperCase()} in web/.env.local.`
        : "Gasless deposits aren't available right now. Use a standard deposit.",
      503,
    );
  }

  const { pot, from, amount, validAfter, validBefore, signature } = body;
  if (
    !(typeof pot === "string" && isAddress(pot)) ||
    !(typeof from === "string" && isAddress(from)) ||
    !isUint(amount) || !isUint(validAfter) || !isUint(validBefore) ||
    !(typeof signature === "string" && isHex(signature))
  ) {
    return fail("Malformed deposit request.");
  }
  if (BigInt(amount) < MIN_DEPOSIT) return fail("Gasless deposits start at 0.10 tUSD8.");
  const now = BigInt(Math.floor(Date.now() / 1000));
  if (BigInt(validBefore) > now + MAX_WINDOW_SECONDS) return fail("Signature window is too long (max 1 hour).");
  if (limited(`relay-member:${from.toLowerCase()}`, PER_MEMBER_PER_MINUTE)) return fail("Too many deposits from this address. Wait a minute.", 429);

  let v: bigint | undefined, r: Hex, s: Hex, yParity: number | undefined;
  try {
    ({ v, r, s, yParity } = parseSignature(signature));
  } catch {
    return fail("Invalid signature.");
  }
  const vNum = v !== undefined ? Number(v) : 27 + (yParity ?? 0);

  const transport = http();
  const client = createPublicClient({ chain: net.chain, transport });
  const wallet = createWalletClient({ account, chain: net.chain, transport });
  const potAddr = pot as Address;

  const flightKey = `${net.chain.id}:${potAddr.toLowerCase()}:${from.toLowerCase()}`;
  if (!claimInFlight(flightKey)) return fail("A deposit from you to this pot is already being submitted.", 409);
  try {
    if (!(await client.readContract({ address: factory, abi: potFactoryAbi, functionName: "isPot", args: [potAddr] }))) {
      return fail("This pot wasn't made by this app's factory.", 403);
    }
    if (overDailyLimit("relay", DAILY_TX_LIMIT)) return fail("The relayer reached its daily limit. Use a standard deposit.", 503);

    const call = {
      account,
      address: potAddr,
      abi: potAbi,
      functionName: "depositWithAuthorization",
      args: [from, BigInt(amount), BigInt(validAfter), BigInt(validBefore), vNum, r, s],
    } as const;
    await client.simulateContract(call);
    const hash = await wallet.writeContract({ ...call, type: "legacy" });
    countDaily("relay");
    return NextResponse.json({ hash });
  } catch (e) {
    if (e instanceof BaseError && /insufficient funds/i.test(e.message)) {
      console.error("[relay] relayer is out of gas", account.address);
      return fail("The relayer is out of gas. Use a standard deposit for now.", 503);
    }
    return fail(explain(e));
  } finally {
    releaseInFlight(flightKey);
  }
}
