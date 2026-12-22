// Tests for the activity filters and the CSV statement. Run: pnpm --filter web test
import { test } from "node:test";
import assert from "node:assert/strict";
import { activityCsv, cell, matches } from "../src/lib/activity.ts";

const A = "0x00000000000000000000000000000000000000a1";
const M = "0x00000000000000000000000000000000000000b2";
const tx = (n) => `0x${n.toString(16).padStart(64, "0")}`;

// Newest first, the way useActivity returns them.
const items = [
  { type: "refunded", who: A, amount: 1_500_000n, block: 9n, tx: tx(9) },
  { type: "executed", id: 2n, kind: 5, block: 8n, tx: tx(8) },
  { type: "tripped", block: 7n, tx: tx(7) },
  { type: "blocked", to: M, amount: 50_000_000n, reason: 2, strikes: 3, block: 7n, tx: tx(7) },
  { type: "paused", who: A, block: 6n, tx: tx(6) },
  { type: "spent", to: M, amount: 300_000n, byAgent: true, memo: "3 tickets, \"student\" price", block: 5n, tx: tx(5) },
  { type: "deposit", who: A, amount: 2_000_000n, block: 4n, tx: tx(4) },
];
const names = (a) => (a === M ? "City Museum" : undefined);

test("filters group the events", () => {
  const types = (f) => items.filter((x) => matches(x, f)).map((x) => x.type);
  assert.deepEqual(types("all").length, 7);
  assert.deepEqual(types("money"), ["refunded", "spent", "deposit"]);
  assert.deepEqual(types("refused"), ["tripped", "blocked", "paused"]);
  assert.deepEqual(types("votes"), ["executed"]);
});

test("the statement is oldest first, with signed amounts", () => {
  const lines = activityCsv(items, names).trimEnd().split("\r\n");
  assert.equal(lines[0], "block,event,address,name,amount_tusd8,by,memo,tx");
  assert.equal(lines.length, 8);
  assert.equal(lines[1], `4,deposit,${A},,+2,member,,${tx(4)}`);
  assert.equal(lines[2], `5,payment,${M},City Museum,-0.3,agent,"3 tickets, ""student"" price",${tx(5)}`);
  assert.equal(lines[4], `7,refused,${M},City Museum,50,agent,"over the per-payment cap, strike 3",${tx(7)}`);
  assert.equal(lines[7], `9,refund,${A},,-1.5,member,,${tx(9)}`);
});

test("cells that a spreadsheet would run as formulas are neutralised", () => {
  assert.equal(cell("=HYPERLINK(\"http://x\")"), "\"'=HYPERLINK(\"\"http://x\"\")\"");
  assert.equal(cell("-1+2"), "'-1+2");
  assert.equal(cell("+A1"), "'+A1");
  assert.equal(cell("-0.3"), "-0.3", "a plain number stays a number");
  assert.equal(cell("@SUM(A1)"), "'@SUM(A1)");
  assert.equal(cell("pizza"), "pizza");
  assert.equal(cell("line\nbreak"), "\"line\nbreak\"");
});

test("a member's memo cannot become a formula in the statement", () => {
  const evil = [{ type: "spent", to: M, amount: 1n, byAgent: false, memo: "=cmd|' /C calc'!A0", block: 1n, tx: tx(1) }];
  const row = activityCsv(evil, names).split("\r\n")[1];
  assert.ok(row.includes(",'=cmd|"), row);
});
