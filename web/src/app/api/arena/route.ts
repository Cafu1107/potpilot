import { NextResponse } from "next/server";
import { isAddress, type Address } from "viem";
import { STEPS, type StepId } from "@/lib/arena";
import { ArenaError, arenaStart, arenaStatus, arenaStep } from "@/lib/server/arena";
import { clientIp, limited, overDailyLimit, countDaily } from "@/lib/server/rails";

/**
 * The live arena. GET: is it ready, and which pot ran last. POST {action:"start"}: open a run (or pick
 * up the unfinished one). POST {action:"step", pot, step}: run one step. Each step checks the chain
 * first, so repeating a call never repeats a payment.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const RUNS_PER_DAY = Number(process.env.ARENA_RUNS_PER_DAY ?? 60);
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status, headers: { "cache-control": "no-store" } });

export async function GET() {
  try {
    return NextResponse.json(await arenaStatus(), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return fail(e instanceof Error ? e.message : "The arena isn't available.", 503);
  }
}

export async function POST(req: Request) {
  const ip = clientIp(req);
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return fail("Invalid JSON.");
  }
  try {
    if (body.action === "start") {
      if (limited(`arena-start:${ip}`, 3, 10 * 60_000)) return fail("You started a few runs already. Watch this one, or wait ten minutes.", 429);
      if (overDailyLimit("arena", RUNS_PER_DAY)) return fail("The arena ran a lot today. Watch the latest run below, or come back tomorrow.", 503);
      const r = await arenaStart();
      if (!r.resumed) countDaily("arena");
      return NextResponse.json(r);
    }
    if (body.action === "step") {
      if (limited(`arena-step:${ip}`, 40)) return fail("Too many steps. Wait a minute.", 429);
      const { pot, step } = body;
      if (!(typeof pot === "string" && isAddress(pot))) return fail("Malformed pot.");
      if (!(typeof step === "string" && STEPS.some((s) => s.id === step))) return fail("Unknown step.");
      return NextResponse.json(await arenaStep(pot as Address, step as StepId));
    }
    return fail("Unknown action.");
  } catch (e) {
    if (e instanceof ArenaError) return fail(e.message, e.status);
    console.error("[arena]", e);
    return fail("The arena hit an error. Try again.", 500);
  }
}
