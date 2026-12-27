// Which charge a receipt belongs to, and which later bank row would count the same money twice.
// Pure: no database. `node src/lib/receipt-match.test.ts` runs it.
import { merchantsMatch } from "./mcp/writes.ts";
import { cleanName } from "./recurring-find.ts";

export type Charge = {
  id: string;
  merchant: string;
  amount: number;
  currency: string | null; // null means the home currency
  date: string;
};

/** Multiply an amount in `from` to get `to`. Null when that pair has no rate. */
export type RateBook = (from: string, to: string, date: string) => number | null;

export type RateRow = { date: string; quote: string; rate: number };

export type MatchHit = { id: string; score: number; days: number; amountCompared: boolean };

const WINDOW = 10;
// Place and payment words that show up on many charges, so they are not a merchant match on their own.
const STOP = new Set("bill bills com www order store payment purchase online card debit credit annual monthly weekly family invoice receipt tax paid subscription thailand bangkok sydney melbourne australia auckland london singapore".split(" "));

/** Drop Apple Pay, PayPal and the other rails, so the merchant name can match the bank descriptor. */
export function payName(s: string): string {
  return s
    .replace(/\b(apple pay|google pay|samsung pay|paypal|visa|mastercard|american express|paywave|contactless)\b/gi, " ")
    .replace(/[#*]+/g, " ");
}

const closeCache = new Map<string, { pay: string; words: Set<string>; list: string[] }>();
const closeInfo = (s: string) => {
  let x = closeCache.get(s);
  if (!x) {
    const pay = payName(s);
    const list = cleanName(pay).split(" ").filter((w) => w.length >= 5 && !STOP.has(w));
    x = { pay, list, words: new Set(list) };
    if (closeCache.size > 2000) closeCache.clear();
    closeCache.set(s, x);
  }
  return x;
};
export function merchantsClose(a: string, b: string): boolean {
  const x = closeInfo(a);
  const y = closeInfo(b);
  if (merchantsMatch(x.pay, y.pay)) return true;
  return x.list.some((w) => y.words.has(w));
}

function daysBetween(a: string, b: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a) || !/^\d{4}-\d{2}-\d{2}$/.test(b)) return null;
  const ms = Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  return Math.abs(Math.round(ms / 864e5));
}

function inHome(amount: number, currency: string | null, home: string, rate: RateBook, date: string): number | null {
  const cur = (currency || home).toUpperCase();
  if (cur === home) return amount;
  const r = rate(cur, home, date);
  if (r == null || !Number.isFinite(r) || r <= 0) return null;
  return amount * r;
}

// "yes" amounts match, "no" they don't, "skip" the currencies differ and there is no rate to compare them.
function amountsClose(a: Charge, b: Charge, home: string, rate: RateBook): "yes" | "no" | "skip" {
  const ca = (a.currency || home).toUpperCase();
  const cb = (b.currency || home).toUpperCase();
  if (ca === cb) return Math.abs(Math.round(a.amount * 100) - Math.round(b.amount * 100)) <= 1 ? "yes" : "no";
  const day = a.date <= b.date ? a.date : b.date;
  const ha = inHome(a.amount, ca, home, rate, day);
  const hb = inHome(b.amount, cb, home, rate, day);
  if (ha == null || hb == null) return "skip";
  const tol = Math.max(1, Math.abs(ha) * 0.04);
  return Math.abs(ha - hb) <= tol ? "yes" : "no";
}

/** Likely charges for one receipt, best first. A different currency with no rate is still offered, so the person can check the total. */
export function rankMatches(needle: Charge, rows: Charge[], home: string, rate: RateBook): MatchHit[] {
  const homeU = home.toUpperCase();
  const hits: MatchHit[] = [];
  for (const row of rows) {
    if (row.id === needle.id) continue;
    const days = daysBetween(needle.date, row.date);
    if (days == null || days > WINDOW) continue;
    if (!merchantsClose(needle.merchant, row.merchant)) continue;
    const compared = amountsClose(needle, row, homeU, rate);
    if (compared === "no") continue;
    const strong = merchantsMatch(payName(needle.merchant), payName(row.merchant));
    const score = (strong ? 40 : 20) + (compared === "yes" ? 50 : 0) + (WINDOW - days) * 5;
    hits.push({ id: row.id, score, days, amountCompared: compared === "yes" });
  }
  hits.sort((a, b) => b.score - a.score || a.days - b.days || a.id.localeCompare(b.id));
  return hits.slice(0, 5);
}

export function matchWhy(hit: { days: number; amountCompared: boolean }): string {
  if (!hit.amountCompared) return "Same merchant and a close date. The amounts are in different currencies, so check the total.";
  if (hit.days === 0) return "Same merchant, amount and day.";
  return "Same merchant and a close amount and date.";
}

/**
 * A new bank row that matches spending already filed from an approved receipt.
 * Only a compared amount counts: a missing exchange rate is not treated as a duplicate.
 * One receipt flags one bank row, the closest.
 */
export function flagsFor(incoming: Charge[], filed: Charge[], home: string, rate: RateBook): { id: string; duplicateOf: string }[] {
  const pairs: { id: string; duplicateOf: string; score: number }[] = [];
  for (const inc of incoming) {
    for (const hit of rankMatches(inc, filed, home, rate)) {
      if (!hit.amountCompared) continue;
      pairs.push({ id: inc.id, duplicateOf: hit.id, score: hit.score });
    }
  }
  pairs.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const usedIn = new Set<string>();
  const usedFiled = new Set<string>();
  const out: { id: string; duplicateOf: string }[] = [];
  for (const p of pairs) {
    if (usedIn.has(p.id) || usedFiled.has(p.duplicateOf)) continue;
    usedIn.add(p.id);
    usedFiled.add(p.duplicateOf);
    out.push({ id: p.id, duplicateOf: p.duplicateOf });
  }
  return out;
}

/** What Approve says before it adds the receipt as its own spending row. */
export function createSpendingLine(o: { currency: string | null; home: string; category: string | null; hasRate: boolean }): string {
  const homeU = o.home.toUpperCase();
  const cur = (o.currency || homeU).toUpperCase();
  const cat = o.category ? ` Category: ${o.category}.` : "";
  if (cur === homeU) return `Add it as spending.${cat}`;
  if (o.hasRate) return `Add it as spending in ${cur}. Totals convert it to ${homeU}.${cat}`;
  return `Add it as spending in ${cur}. No exchange rate for ${cur} yet, so totals may leave it out until one is available.${cat}`;
}

/** Rates the way public.fx does: each quote is units per euro, and a missing day uses the nearest stored day. */
export function rateBook(rows: RateRow[]): RateBook {
  const byDate = new Map<string, Map<string, number>>();
  for (const r of rows) {
    if (!(r.rate > 0)) continue;
    const d = r.date.slice(0, 10);
    const m = byDate.get(d) ?? new Map<string, number>();
    m.set(r.quote.toUpperCase(), r.rate);
    byDate.set(d, m);
  }
  const dates = [...byDate.keys()].sort();
  const tables = new Map<string, Map<string, number> | null>();
  const table = (date: string) => {
    if (tables.has(date)) return tables.get(date)!;
    let lo = 0, hi = dates.length - 1, best = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (dates[mid] <= date) { best = mid; lo = mid + 1; }
      else hi = mid - 1;
    }
    const row = best >= 0 ? (byDate.get(dates[best]) ?? null) : dates.length ? (byDate.get(dates[0]) ?? null) : null;
    tables.set(date, row);
    return row;
  };
  return (from, to, date) => {
    const f = from.toUpperCase();
    const t = to.toUpperCase();
    if (f === t) return 1;
    const m = table(date);
    if (!m) return null;
    const eur = (c: string) => (c === "EUR" ? 1 : m.get(c));
    const a = eur(f);
    const b = eur(t);
    if (a == null || b == null || a === 0) return null;
    return b / a;
  };
}
