import { formatUnits } from "viem";
import type { ActivityItem } from "@/components/usePot";

// Filters and the CSV statement for a pot's activity. No React or wallet code here, so tests can import it.

const DECIMALS = 6; // tUSD8, as in format.ts (not imported, so tests can load this file on its own)

export type ActivityFilter = "all" | "money" | "refused" | "votes";

export const FILTERS: { id: ActivityFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "money", label: "Money" },
  { id: "refused", label: "Refused" },
  { id: "votes", label: "Votes" },
];

const GROUP: Record<ActivityItem["type"], Exclude<ActivityFilter, "all">> = {
  deposit: "money",
  spent: "money",
  refunded: "money",
  blocked: "refused",
  tripped: "refused",
  paused: "refused",
  executed: "votes",
};

export function matches(item: ActivityItem, filter: ActivityFilter): boolean {
  return filter === "all" || GROUP[item.type] === filter;
}

export function blockReason(reason: number): string {
  return reason === 1 ? "not an allowed merchant" : reason === 2 ? "over the per-payment cap" : "over the daily budget";
}

/**
 * One cell. Quotes when needed, and text starting with = + - @ (or tab / carriage return) gets a ' in front,
 * because memos are written by members and a spreadsheet would otherwise run them as formulas.
 * A plain signed number ("+2", "-0.3") stays a number.
 */
export function cell(value: string): string {
  const formula = /^[=+\-@\t\r]/.test(value) && !/^[+-]?\d+(\.\d+)?$/.test(value);
  const safe = formula ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

const amount = (v: bigint, sign: "+" | "-" | "") => `${sign}${formatUnits(v, DECIMALS)}`;

/**
 * A statement of the given items, oldest first. Amounts are tUSD8 with a sign: + into the pot, - out of it;
 * a refused payment has no sign because nothing moved. `nameOf` turns an address into a merchant name or "".
 */
export function activityCsv(items: ActivityItem[], nameOf: (address: string) => string | undefined): string {
  const rows = [["block", "event", "address", "name", "amount_tusd8", "by", "memo", "tx"]];
  for (const x of [...items].reverse()) {
    switch (x.type) {
      case "deposit":
        rows.push([x.block.toString(), "deposit", x.who, nameOf(x.who) ?? "", amount(x.amount, "+"), "member", "", x.tx]);
        break;
      case "spent":
        rows.push([x.block.toString(), "payment", x.to, nameOf(x.to) ?? "", amount(x.amount, "-"), x.byAgent ? "agent" : "vote", x.memo, x.tx]);
        break;
      case "refunded":
        rows.push([x.block.toString(), "refund", x.who, nameOf(x.who) ?? "", amount(x.amount, "-"), "member", "", x.tx]);
        break;
      case "blocked":
        rows.push([x.block.toString(), "refused", x.to, nameOf(x.to) ?? "", amount(x.amount, ""), "agent", `${blockReason(x.reason)}, strike ${x.strikes}`, x.tx]);
        break;
      case "tripped":
        rows.push([x.block.toString(), "tripwire", "", "", "", "contract", "3 refused payments, agent paused", x.tx]);
        break;
      case "paused":
        rows.push([x.block.toString(), "pause", x.who, "", "", "member", "", x.tx]);
        break;
      case "executed":
        rows.push([x.block.toString(), "decision", "", "", "", "vote", `proposal ${x.id} (kind ${x.kind})`, x.tx]);
        break;
    }
  }
  return rows.map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n";
}
