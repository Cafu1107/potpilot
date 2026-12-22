import type { Address } from "viem";

// The rule-based reader. It runs when no language model is configured, or when the model fails,
// so it has to be safe on its own: when it is not sure of the amount it asks instead of guessing.
// Kept apart from understand.ts (server-only, model SDKs) so tests can import it directly.

export interface Candidate {
  address: Address;
  name: string;
  /** Allowed by the pot right now (the agent may pay it on its own, within the caps). */
  allowed: boolean;
  aliases?: string[];
}

export type Intent =
  | { kind: "pay"; merchant: Candidate; amount: string; memo: string; by: Reader }
  | { kind: "none"; reason: string; by: Reader };

export type Reader = "gemini" | "claude" | "rules";

interface Num {
  /** Plain decimal, e.g. "1250.50". */
  value: string;
  start: number;
  end: number;
}

// One number: thousands separators only where they cannot mean anything else ("1.250,50", "1,250.50",
// "2.000.000"), otherwise one decimal mark, "." or ",". Not part of a longer number, not scientific
// notation ("1e30" is no amount).
const NUMBER =
  /(?<![\d.,])(?<!\d[eE][+-]?)(?:(?<trDec>\d{1,3}(?:\.\d{3})+,\d{1,6})|(?<enDec>\d{1,3}(?:,\d{3})+\.\d{1,6})|(?<trInt>\d{1,3}(?:\.\d{3}){2,})|(?<enInt>\d{1,3}(?:,\d{3}){2,})|(?<plain>\d+(?:[.,]\d{1,6})?))(?!\d|[.,]\d|[eE][+-]?\d)/g;

/** "4 tickets at 3 each", "2 x 0.15", "tanesi 4": a unit price, and this reader does not multiply. */
const MULTIPLY = /\d\s*[x×*]\s*\d|\b(each|apiece|per (person|ticket|piece|head|item))\b|tanesi|tanesine|kişi başı|kisi basi|adet başı|adedi/;
/** A word that marks the total; the number closest to it is the amount. */
const TOTAL = /\b(total|in all|altogether)\b|toplam|hepsi/;
/** A currency right after the number ("0.30 tUSD8", "12 usd") or a dollar sign right before it. */
const CURRENCY_AFTER = /^\s*(tusd8|usd|dollars?|dolar)\b/;
const CURRENCY_BEFORE = /\$\s*$/;

function numbers(text: string): Num[] {
  const out: Num[] = [];
  for (const m of text.matchAll(NUMBER)) {
    const g = m.groups!;
    const value = g.trDec
      ? g.trDec.replace(/\./g, "").replace(",", ".")
      : g.enDec
        ? g.enDec.replace(/,/g, "")
        : g.trInt
          ? g.trInt.replace(/\./g, "")
          : g.enInt
            ? g.enInt.replace(/,/g, "")
            : g.plain!.replace(",", ".");
    out.push({ value, start: m.index!, end: m.index! + m[0].length });
  }
  return out;
}

/** Blanks out the merchant's own words ("Cafe 24") and hex strings, so their digits are not read as the amount. */
function maskWords(lower: string, words: string[]): string {
  let s = lower.replace(/0x[0-9a-f.…]+/g, (w) => " ".repeat(w.length));
  for (const w of words) {
    const word = w.toLocaleLowerCase("tr");
    if (!word) continue;
    for (let i = s.indexOf(word); i !== -1; i = s.indexOf(word, i + word.length)) {
      s = s.slice(0, i) + " ".repeat(word.length) + s.slice(i + word.length);
    }
  }
  return s;
}

/** Plain matching: a merchant name or alias picks the merchant, and the amount is the one number that is clearly it. */
export function withRules(text: string, merchants: Candidate[]): Intent {
  const lower = text.toLocaleLowerCase("tr");
  if (/0x[0-9a-f]{40}/i.test(text)) {
    return { kind: "none", reason: "I only pay merchants by name. To add a new address, propose it to the group.", by: "rules" };
  }
  const hit = merchants.find((m) => [m.name, ...(m.aliases ?? [])].some((w) => lower.includes(w.toLocaleLowerCase("tr"))));
  if (!hit) return { kind: "none", reason: "I couldn't tell which merchant you mean. Use a name from the pot's merchant list.", by: "rules" };

  const masked = maskWords(lower, [hit.name, ...(hit.aliases ?? [])]);
  const nums = numbers(masked);
  if (!nums.length) return { kind: "none", reason: `How much should I pay ${hit.name}?`, by: "rules" };

  let amount: Num | undefined;
  const total = TOTAL.exec(masked);
  if (total) {
    const at = total.index;
    const end = at + total[0].length;
    const distance = (n: Num) => (n.end <= at ? at - n.end : Math.max(0, n.start - end));
    amount = [...nums].sort((a, b) => distance(a) - distance(b))[0];
  } else if (MULTIPLY.test(masked)) {
    return {
      kind: "none",
      reason: `What is the total for ${hit.name}? Without the AI reader I don't multiply, so please give one amount.`,
      by: "rules",
    };
  } else {
    amount =
      nums.find((n) => CURRENCY_AFTER.test(masked.slice(n.end)) || CURRENCY_BEFORE.test(masked.slice(0, n.start))) ?? nums[0];
  }
  return { kind: "pay", merchant: hit, amount: amount!.value, memo: text.slice(0, 100), by: "rules" };
}
