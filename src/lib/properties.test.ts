// Property based tests. Deterministic seeds, no dependencies. `node src/lib/properties.test.ts`
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { mask, unmask, unmaskStream, newNames, ph, scrubText, roundMoney, modeOf, levelFor } from "./privacy.ts";
import { parseDate, parseAmount, readTable, withKeys, applyMapping, categoryKey } from "./statement.ts";
import { nextAfter, findRecurring, cleanName } from "./recurring-find.ts";
import { roundUp, median, suggest, wellOff, merge, budgetChanges, yearView, daysBetween, scaleBudget, tone } from "./budget.ts";
import { COUNTRIES, countryOf, toolAllowed, wantsAkahu } from "./countries.ts";
import { profileFields, validSave, validGoalPlan, hasTarget, GOALS, TARGET_GOALS, topicsOf } from "./advice.ts";
import { parseEnv, updateEnvText, validate } from "./envfile.ts";
import { mergeTags, findsSomething, matches, applyRules, inDays, validRules, type Rule } from "./rules.ts";
import { pairTransfers } from "./transfers.ts";
import { rateBook, flagsFor, rankMatches, payName } from "./receipt-match.ts";
import { cashBalance, safeToSpend, leftThisMonth, idleCash, matchCheck, isCash } from "./insights.ts";
import { payoff } from "./debt.ts";
import { sameDollars } from "./checkins.ts";
import { parseAmount as fmtParseAmount } from "./format.ts";
import { chatChoice, favoritesOf } from "./llm/models.ts";

const rng = (seed: number) => () => {
  let t = (seed += 0x6d2b79f5);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const int = (r: () => number, lo: number, hi: number) => lo + Math.floor(r() * (hi - lo + 1));
const pick = <T,>(r: () => number, xs: T[]) => xs[Math.floor(r() * xs.length)];
const check = (name: string, n: number, f: (r: () => number) => void, seed = 1) => {
  const r = rng(seed);
  for (let i = 0; i < n; i++) {
    try { f(r); } catch (e) { throw new Error(`${name} failed on case ${i}: ${(e as Error).message}`); }
  }
};
const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const referenceMask = (text: string, names: ReturnType<typeof newNames>) => {
  for (const [p, real] of [...names.back.entries()].filter(([, real]) => real.length >= 3).sort((a, b) => b[1].length - a[1].length))
    text = text.replace(new RegExp(`(?<![\\w])${escRe(real)}(?![\\w])`, "gi"), p);
  return text;
};

// ---- Privacy: the fast matcher must exactly match the old name-by-name regex replacement.
check("privacy mask equivalence and roundtrip", 150, (r) => {
  const pool = ["Acme", "Acme Corp", "ACME", "Corp", "Cafe", "Café", "Blue Bank", "Blue", "Bank", "Netflix", "Netflix Inc", "X1", "Big-Tel", "O'Neil"];
  const names = newNames();
  const chosen = [...new Set(Array.from({ length: int(r, 3, 10) }, () => pick(r, pool)))];
  chosen.forEach((n, i) => ph(names, i % 2 ? "Merchant" : "Subscription", n));
  const words = ["hello", "acme", "ACME", "corp", "ACME CORP", "cafe", "Café", "blue", "bank", "Netflix", "x1", "Big-Tel", "O'Neil", "a-b", "unknown", "--"];
  const text = Array.from({ length: int(r, 1, 25) }, () => pick(r, words)).join(pick(r, [" ", " ", "-", ": ", "/"]));
  assert.equal(mask(text, names), referenceMask(text, names));
  const clean = [...new Set(names.back.values())].join(" ; ");
  assert.equal(unmask(mask(clean, names), names), clean);
  const masked = mask(text, names);
  let streamed = "";
  const stream = unmaskStream(names, (t) => (streamed += t));
  const size = int(r, 1, 5);
  for (let i = 0; i < masked.length; i += size) stream.push(masked.slice(i, i + size));
  stream.flush();
  assert.equal(streamed, unmask(masked, names));
  assert.equal(scrubText("no names, $1,234.50", names).includes("$1,234.50"), false);
});

// ---- Money rounding: never zeroes a real charge, keeps sign, lands on the documented grid.
check("roundMoney properties", 500, (r) => {
  const n = (r() - 0.5) * 10000;
  const out = roundMoney(n);
  assert.equal(Object.is(out, -0), false);
  if (n === 0) assert.equal(out, 0);
  else {
    assert.equal(Math.sign(out), Math.sign(n));
    assert.ok(Math.abs(out) > 0);
    const step = Math.abs(n) < 100 ? 5 : Math.abs(n) < 1000 ? 10 : 100;
    assert.equal(Math.abs(out) % step, 0);
  }
  assert.equal(roundMoney(0.01), 5);
  assert.equal(roundMoney(-0.01), -5);
  assert.equal(roundMoney(1234), 1200);
});
assert.equal(modeOf({ ai_mode: "off" }), "off");
assert.equal(modeOf({ ai_mode: "nope" }), "summary");
assert.equal(levelFor("local", "local"), "full");
assert.equal(levelFor("local", "claude"), "summary");
assert.equal(levelFor("off", "local"), "off");

// ---- Statement parsing: dates, amounts, CSV quoting, stable keys, categories.
check("parseDate numeric forms", 300, (r) => {
  const y = int(r, 2000, 2099), m = int(r, 1, 12), last = new Date(Date.UTC(y, m, 0)).getUTCDate(), d = int(r, 1, last);
  const want = iso(y, m, d);
  const pad = (x: number) => String(x).padStart(2, "0");
  assert.equal(parseDate(want, "dmy"), want);
  assert.equal(parseDate(`${y}/${m}/${d}`, "dmy"), want);
  assert.equal(parseDate(`${y}.${m}.${d}`, "mdy"), want);
  assert.equal(parseDate(`${y}-${pad(m)}-${pad(d)}`, "ymd"), want);
  assert.equal(parseDate(`${y}${pad(m)}${pad(d)}`, "dmy"), want);
  if (d <= 12) {
    assert.equal(parseDate(`${d}/${m}/${y}`, "dmy"), want);
    assert.equal(parseDate(`${m}/${d}/${y}`, "mdy"), want);
  }
  assert.equal(parseDate(`${pad(d)}/${pad(m)}/${y}`, "dmy"), want);
});
assert.equal(parseDate("2024/02/29", "dmy"), "2024-02-29");
assert.equal(parseDate("2025/02/29", "dmy"), null);
assert.equal(parseDate("1 Oct 2026", "dmy"), "2026-10-01");

check("parseAmount locales and signs", 200, (r) => {
  const cents = int(r, 0, 999999), n = cents / 100;
  const en = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
  const de = new Intl.NumberFormat("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
  assert.ok(Math.abs((parseAmount(en, "en-US") ?? NaN) - n) < 0.006);
  assert.ok(Math.abs((parseAmount(de, "de-DE") ?? NaN) - n) < 0.006);
  assert.ok(Math.abs((fmtParseAmount(en, { currency: "USD", locale: "en-US" }) ?? NaN) - n) < 0.006);
});
assert.equal(parseAmount("(12.50)", "en-US"), -12.5);
assert.equal(parseAmount("-12.50", "en-US"), -12.5);
assert.equal(parseAmount("12.50-", "en-US"), -12.5);
assert.equal(parseAmount("1,234.56", "en-US"), 1234.56);
assert.equal(parseAmount("1.234,56", "de-DE"), 1234.56);

check("quoted CSV table survives readTable", 80, (r) => {
  const cell = () => {
    const base = Array.from({ length: int(r, 1, 5) }, () => pick(r, ["abc", "x y", "a,b", 'q"u', "2026-01-02", "12.50"])).join(" ");
    return base;
  };
  const header = ["Date", "Name", "Amount"];
  const sent = Array.from({ length: int(r, 1, 8) }, () => [iso(2026, int(r, 1, 12), int(r, 1, 28)), cell(), String(int(r, 1, 999) / 10)]);
  const quote = (x: string) => `"${x.replace(/"/g, '""')}"`;
  const text = [header, ...sent].map((row) => row.map(quote).join(",")).join("\r\n");
  const table = readTable(text);
  assert.deepEqual(table.header, header);
  const got = table.rows.map((row) => row.slice(0, 3));
  assert.deepEqual(got, sent.map((row) => row.map((x) => x.trim())));
});

check("stable keys and mapping", 100, (r) => {
  const rows = Array.from({ length: int(r, 1, 10) }, () => ({
    date: iso(2026, 1, int(r, 1, 3)),
    amount: pick(r, [5, 5, 12.5, 12.5]),
    name: pick(r, ["Coffee", "coffee", "Bus"]),
  }));
  const keyed = withKeys(rows);
  for (let i = 0; i < keyed.length; i++) {
    const base = `${keyed[i].date}|${keyed[i].amount.toFixed(2)}|${keyed[i].name.toLowerCase()}`;
    assert.ok(keyed[i].key.startsWith(base + "|"));
    for (let j = 0; j < i; j++) if (keyed[j].key === keyed[i].key) assert.fail("duplicate key");
  }
  assert.equal(withKeys([{ date: "2026-01-01", amount: 1, name: "A" }], ["bank-1"])[0].key, "id:bank-1");
  const mapped = applyMapping(
    { header: ["Date", "Name", "Amount"], rows: [[iso(2026, 1, 2), " Shop ", ""], ["bad", "X", "4"]] },
    { date: 0, name: 1, amount: 2, debit: -1, credit: -1, order: "ymd", outPositive: false },
    "en-US",
  );
  assert.equal(mapped.skipped, 2);
});
assert.equal(categoryKey("  GROCERIES "), "GROCERIES");
assert.equal(categoryKey("Some label", { MY: "Some label" }), "MY");
assert.equal(categoryKey(undefined), null);

// ---- Recurring: nextAfter equals the definition (first date on or after today), including month end clamping.
const refNext = (last: string, frequency: string, today: string) => {
  const day = (s: string) => Date.parse(s + "T00:00:00Z");
  const ymd = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const [y, m, d] = last.split("-").map(Number);
  const months = frequency === "MONTHLY" ? 1 : frequency === "QUARTERLY" ? 3 : frequency === "ANNUALLY" ? 12 : 0;
  const on = (i: number) => {
    if (!months) return ymd(day(last) + i * (frequency === "WEEKLY" ? 7 : 14) * 864e5);
    const t = new Date(Date.UTC(y, m - 1 + i * months, 1));
    const dim = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
    return iso(t.getUTCFullYear(), t.getUTCMonth() + 1, Math.min(d, dim));
  };
  let i = 1;
  while (on(i) < today) i++;
  return on(i);
};
check("nextAfter matches definition", 300, (r) => {
  const last = iso(int(r, 1995, 2030), int(r, 1, 12), int(r, 1, 31) <= 28 ? int(r, 1, 28) : int(r, 1, 28));
  const today = iso(int(r, 1995, 2035), int(r, 1, 12), int(r, 1, 28));
  for (const f of ["WEEKLY", "BIWEEKLY", "MONTHLY", "QUARTERLY", "ANNUALLY"] as const)
    assert.equal(nextAfter(last, f, today), refNext(last, f, today), `${last} ${f} ${today}`);
  for (const [last, f, today] of [["2025-01-31", "MONTHLY", "2025-02-15"], ["2024-01-31", "MONTHLY", "2024-03-01"], ["2024-02-29", "ANNUALLY", "2025-02-01"]] as const) {
    const got = nextAfter(last, f, today);
    assert.equal(got, refNext(last, f, today));
    assert.ok(got >= today);
  }
});
check("findRecurring invariants", 40, (r) => {
  const start = Date.parse("2024-01-15T00:00:00Z");
  const step = pick(r, [7, 14, 30]);
  const rows = Array.from({ length: int(r, 3, 8) }, (_, i) => ({
    name: "Demo Shop",
    date: new Date(start + i * step * 864e5).toISOString().slice(0, 10),
    amount: 20 + (i % 2 ? 0.01 : 0),
    category: "Shopping",
  }));
  const today = new Date(start + 400 * 864e5).toISOString().slice(0, 10);
  const found = findRecurring(rows, today);
  assert.equal(found.length, 1);
  assert.equal(found[0].is_income, false);
  assert.ok(found[0].next_date >= today);
  assert.equal(found[0].key, `out:${cleanName("Demo Shop")}`);
  const many = findRecurring([...rows, ...foundRecurringExtra(start)], today);
  for (let i = 1; i < many.length; i++) assert.ok(many[i - 1].next_date <= many[i].next_date);
});
function foundRecurringExtra(start: number) {
  return Array.from({ length: 4 }, (_, i) => ({ name: "Other Bill", date: new Date(start + i * 14 * 864e5).toISOString().slice(0, 10), amount: 50, category: "Utilities" }));
}

// ---- Budget maths.
check("budget properties", 300, (r) => {
  const n = int(r, 1, 5000);
  const up = roundUp(n);
  assert.ok(up >= n && up % (n < 200 ? 10 : n < 1000 ? 25 : 50) === 0);
  const xs = Array.from({ length: int(r, 1, 9) }, () => int(r, 0, 500));
  const med = median(xs);
  assert.equal(med, median([...xs].reverse()));
  assert.ok(med >= Math.min(...xs) && med <= Math.max(...xs));
  const avg = int(r, 0, 500), spent = int(r, 0, 500);
  assert.ok(suggest(avg, spent) >= Math.max(avg, spent));
  const b = int(r, 10, 1000), s = int(r, 0, 1200);
  assert.equal(wellOff(b, s), s > 0 && Math.abs(b - s) >= Math.max(25, b * 0.2));
  const cur = { a: 100, b: 200, c: 300 };
  assert.deepEqual(merge(cur, { a: 150, b: null, d: 5 }), { a: 150, c: 300, d: 5 });
  assert.deepEqual(budgetChanges({ A: 100, b: 200 }, [{ id: "a", label: "A" }, { id: "b", label: "B" }], { a: 100, b: 200 }), []);
  const changes = budgetChanges({ A: 125.4, "New thing": 40, c: null }, [{ id: "a", label: "A" }, { id: "c", label: "C" }], { a: 100, c: 30 });
  assert.deepEqual(changes, [
    { id: "a", label: "A", from: 100, to: 125 },
    { id: null, label: "New thing", from: null, to: 40 },
    { id: "c", label: "C", from: 30, to: null },
  ]);
});
assert.equal(daysBetween("2026-01-01", "2026-01-01"), 1);
assert.equal(daysBetween("2026-01-01", "2026-01-31"), 31);
assert.equal(scaleBudget(304.4, 30.44), 304.4);
{
  const v = yearView([{ month: "2026-03", cats: { a: 0 } }, { month: "2026-01", cats: { a: 0 } }, { month: "2026-02", cats: { a: 10 } }], { a: 50 }, null);
  assert.equal(v.rows.length, 2);
  assert.equal(v.budget, 100);
  assert.equal(v.spent, 10);
  assert.equal(tone(100, 100), "near");
  assert.equal(tone(101, 100), "over");
  assert.equal(tone(84, 100), "ok");
  assert.equal(tone(85, 100), "near");
}

// ---- Country gating and advice.
for (const c of COUNTRIES) {
  assert.equal(toolAllowed("card_recommendations", c.code), c.code === "US");
  assert.equal(toolAllowed("match_check", c.code), c.tax === "us");
  assert.equal(toolAllowed("anything_else", c.code), true);
  const fields = profileFields(c.code);
  assert.equal(new Set(fields.map((f) => f.key)).size, fields.length);
  for (const f of fields) {
    assert.ok(f.options.length > 0);
    assert.equal(new Set(f.options.map((o) => o.value)).size, f.options.length);
  }
  if (c.code !== "US") for (const k of ["filing", "health", "hsaCover"]) assert.equal(fields.some((f) => f.key === k), false);
  const vs = validSave(c.code, { apply: "x" });
  assert.deepEqual(vs, { fields: {}, goals: [], goalPlans: [] });
}
assert.equal(countryOf("ZZ").code, "ZZ");
assert.equal(countryOf(undefined).code, "US");
assert.equal(wantsAkahu({ country: "NZ" }), true);
assert.equal(wantsAkahu({ country: "US", alsoBanksIn: ["NZ"] }), true);
assert.equal(wantsAkahu({ country: "US" }), false);
check("validSave and goal plans", 100, (r) => {
  const code = pick(r, ["US", "GB", "AU", "NZ", "DE"]);
  const fields = profileFields(code);
  const proposed: Record<string, unknown> = { goalPlans: [{ goal: pick(r, GOALS), amount: 5000, by: "2027-06" }] };
  for (const f of fields) proposed[f.key] = pick(r, f.options).value;
  proposed.filing = "Single"; proposed.bogus = "x";
  const saved = validSave(code, proposed);
  assert.deepEqual(Object.keys(saved.fields).sort(), fields.map((f) => f.key).sort());
  if (code !== "US") assert.equal("filing" in saved.fields, false);
  const bad = validSave(code, { goals: ["Not a goal", ...GOALS.slice(0, 1)] });
  assert.deepEqual(bad.goals, [GOALS[0]]);
  assert.equal(validGoalPlan({ goal: "Buy a home", amount: 0, by: "2027-01" }), null);
  assert.equal(validGoalPlan({ goal: "Buy a home", amount: 100, by: "2027-13" }), null);
  assert.equal(validGoalPlan({ goal: GOALS[0], amount: 100, by: "2027-01" }), null);
  assert.deepEqual(validGoalPlan({ goal: "Buy a home", amount: 1000.4, by: "2027-01", saved: 2.5 }), { goal: "Buy a home", amount: 1000, by: "2027-01", saved: 3 });
});
for (const g of GOALS) assert.equal(hasTarget(g), TARGET_GOALS.includes(g));
assert.equal(hasTarget("My own goal"), true);
assert.deepEqual(topicsOf("tax and retirement and tax"), ["retirement", "tax"]);

// ---- Env file: duplicate keys must not defeat an update, and injection must be rejected.
{
  const text = ["# keep", "FOO=old", "export FOO=older", "BAR='a b' # note", "FOO=oldest", ""].join("\r\n");
  const updated = updateEnvText(text, { FOO: "a b$c", BAZ: "plain", BAR: "" });
  const env = parseEnv(updated);
  assert.equal(env.FOO, "a b$c");
  assert.equal(env.BAR, undefined);
  assert.equal(env.BAZ, "plain");
  assert.equal(updated.split(/\r?\n/).filter((l) => /^\s*(?:export\s+)?FOO\s*=/.test(l)).length, 1);
  assert.ok(updated.includes("# keep"));
  assert.equal(updateEnvText(updated, { FOO: "a b$c", BAZ: "plain", BAR: "" }), updated);
  const bad = validate({ BROKE_COUNTRY: "US\nEVIL=1", PLAID_SECRET: "x\"y" });
  assert.equal(bad.clean.BROKE_COUNTRY, undefined);
  assert.equal(bad.clean.PLAID_SECRET, undefined);
  assert.ok(bad.errors.BROKE_COUNTRY && bad.errors.PLAID_SECRET);
  assert.equal(validate({ BROKE_COUNTRY: "NZ" }).clean.BROKE_COUNTRY, "NZ");
  check("env duplicate update property", 100, (r) => {
    const keys = ["A", "B", "C"];
    const text = Array.from({ length: int(r, 1, 12) }, (_, i) => `${pick(r, keys)}=${i}${pick(r, ["", " # c"])}`).join("\n");
    const updates = Object.fromEntries(keys.filter(() => r() < 0.7).map((k) => [k, `new ${int(r, 0, 9)} ${pick(r, ["x", "y$z"])}`]));
    const once = updateEnvText(text, updates);
    const env = parseEnv(once);
    for (const [k, v] of Object.entries(updates)) assert.equal(env[k], v);
    assert.equal(updateEnvText(once, updates), once);
  });
}

// ---- Rules.
const baseRule = (x: Partial<Rule>): Rule => ({ id: "r", match: "uber", amount_min: null, amount_max: null, category_id: null, rename: null, ignore: null, add_tags: null, ...x });
assert.equal(findsSomething({ match: "  " }), false);
assert.equal(matches({ match: " " }, { name: "anything", amount: 5 }), false);
for (let day = 1; day <= 31; day++) {
  for (const [from, to] of [[null, null], [10, null], [null, 10], [25, 3], [3, 25], [5, 5]] as const) {
    const got = inDays(day, from, to);
    const a = from ?? to, b = to ?? from;
    const want = a == null || b == null ? true : a <= b ? day >= a && day <= b : day >= a || day <= b;
    assert.equal(got, want);
  }
}
assert.deepEqual(mergeTags([" A ", "b"], ["a", "", "B", "c"]), ["A", "b", "c"]);
check("applyRules first wins and tags merge", 100, (r) => {
  const rules = Array.from({ length: int(r, 1, 5) }, (_, i) => baseRule({
    match: pick(r, ["uber", "tri", "zzz", "Uber"]),
    category_id: pick(r, [null, `c${i}`]),
    rename: pick(r, [null, `n${i}`]),
    ignore: pick(r, [null, true, false]),
    add_tags: pick(r, [null, [], [`t${i}`, "Shared"]]),
  }));
  const tx = { name: "UBER TRIP", merchant_name: "Uber", amount: 25 };
  const got = applyRules(rules, tx);
  const matching = rules.filter((x) => matches(x, tx));
  assert.equal(got.category_id, matching.find((x) => x.category_id)?.category_id);
  assert.equal(got.custom_name, matching.find((x) => x.rename)?.rename);
  assert.equal(got.ignored, matching.find((x) => x.ignore != null)?.ignore);
  const tags = mergeTags(...matching.map((x) => x.add_tags));
  if (tags.length) assert.deepEqual(got.tags, tags);
  else assert.equal(got.tags, undefined);
});
{
  const cats = [{ id: "i", label: "Transfers in" }, { id: "o", label: "Transfers out" }];
  const vr = validRules([
    { match: "12", category: "Transfers in" },
    { match: "a1", category: "Transfers in" },
    { match: "--", category: "Transfers in" },
    { match: "uber", category: "Transfers in" },
    { match: "UBER", category: "Transfers out" },
    { match: "a1b", category: "Transfers out" },
  ], cats);
  assert.deepEqual(vr.map((x) => x.match), ["uber", "a1b"]);
}

// ---- Transfers pairings.
check("transfers pairing invariants", 80, (r) => {
  const amount = int(r, 1, 100) + (r() < 0.5 ? 0.25 : 0);
  const d0 = Date.parse("2026-03-10T00:00:00Z");
  const out = { id: "out", date: new Date(d0).toISOString().slice(0, 10), amount, account: { id: "a", name: "Checking", mask: "1234" }, category: { kind: "transfer" } };
  const inn = { id: "in", date: new Date(d0 + int(r, 0, 4) * 864e5).toISOString().slice(0, 10), amount: -amount, account: { id: "b", name: "Savings", mask: null }, category: null };
  const res = pairTransfers([out, inn]);
  assert.deepEqual(res.pairs, [["out", "in"]]);
  assert.ok(res.hidden.has("in"));
  assert.equal(res.to.get("out"), "Savings");
  const far = { ...inn, date: new Date(d0 + 5 * 864e5).toISOString().slice(0, 10) };
  assert.equal(pairTransfers([out, far]).pairs.length, 0);
  const same = { ...out, id: "out2", account: { id: "b", name: "Savings", mask: null } };
  assert.equal(pairTransfers([same, inn]).pairs.length, 0);
});

// ---- Receipt matching: rate lookup matches a linear scan, and flags are one to one.
const refRate = (rows: { date: string; quote: string; rate: number }[], from: string, to: string, date: string) => {
  const f = from.toUpperCase(), t = to.toUpperCase();
  if (f === t) return 1;
  const by = new Map<string, Map<string, number>>();
  for (const r of rows) if (r.rate > 0) {
    const d = r.date.slice(0, 10);
    const m = by.get(d) ?? new Map<string, number>();
    m.set(r.quote.toUpperCase(), r.rate);
    by.set(d, m);
  }
  const dates = [...by.keys()].sort();
  if (!dates.length) return null;
  const day = [...dates].reverse().find((d) => d <= date) ?? dates[0];
  const m = by.get(day)!;
  const e = (c: string) => (c === "EUR" ? 1 : m.get(c));
  const a = e(f), b = e(t);
  return a == null || b == null || a === 0 ? null : b / a;
};
const rateRows = Array.from({ length: 18 }, (_, i) => ({
  date: `2026-0${1 + Math.floor(i / 9)}-${String(1 + (i % 9) * 2).padStart(2, "0")}`,
  quote: ["USD", "GBP", "JPY", "NZD", "USD", "GBP"][i % 6],
  rate: i === 3 ? 0 : 0.8 + i / 10 + (i % 6) / 100,
}));
check("rateBook equals linear scan and inverse", 150, (r) => {
  const rb = rateBook(rateRows);
  const cur = ["EUR", "USD", "GBP", "JPY", "NZD", "CAD"];
  const from = pick(r, cur), to = pick(r, cur);
  const date = `2026-0${int(r, 1, 3)}-${String(int(r, 1, 28)).padStart(2, "0")}`;
  const got = rb(from, to, date), want = refRate(rateRows, from, to, date);
  assert.ok(Math.abs((got ?? NaN) - (want ?? NaN)) < 1e-12 || got === want);
  if (got != null && rb(to, from, date) != null) assert.ok(Math.abs(got * rb(to, from, date)! - 1) < 1e-9);
});
assert.equal(rateBook([])("USD", "EUR", "2026-01-01"), null);
assert.equal(rateBook([])("USD", "USD", "2026-01-01"), 1);
check("rankMatches and flagsFor invariants", 60, (r) => {
  const filed = Array.from({ length: int(r, 1, 7) }, (_, i) => ({
    id: `f${i}`, merchant: "Acme Coffee", amount: 10, currency: "USD", date: iso(2026, 2, 1 + i),
  }));
  const incoming = Array.from({ length: int(r, 1, 5) }, (_, i) => ({
    id: `i${i}`, merchant: "Acme Coffee", amount: 10, currency: "USD", date: iso(2026, 2, 1 + i),
  }));
  const rb = () => 1;
  const hits = rankMatches(incoming[0], filed, "USD", rb);
  assert.ok(hits.length <= 5);
  for (let i = 1; i < hits.length; i++) assert.ok(hits[i - 1].score >= hits[i].score);
  for (const h of hits) assert.ok(h.days <= 10 && h.id !== incoming[0].id && h.amountCompared);
  const flags = flagsFor(incoming, filed, "USD", rb);
  assert.equal(new Set(flags.map((x) => x.id)).size, flags.length);
  assert.equal(new Set(flags.map((x) => x.duplicateOf)).size, flags.length);
  for (const f of flags) assert.ok(incoming.some((x) => x.id === f.id) && filed.some((x) => x.id === f.duplicateOf));
});
assert.ok(payName("Apple Pay Acme").includes("Acme") && !/apple|pay/i.test(payName("Apple Pay Acme")));

// ---- Insights, debt, checkins.
const accts = [
  { type: "depository", subtype: "checking", current_balance: 1000, available_balance: 800, included: true },
  { type: "depository", subtype: "savings", current_balance: 500, available_balance: null, included: true },
  { type: "depository", subtype: "cd", current_balance: 900, available_balance: 900, included: true },
  { type: "depository", subtype: "checking", current_balance: 700, available_balance: 700, included: false },
];
assert.equal(isCash(accts[0]), true);
assert.equal(isCash(accts[2]), false);
assert.equal(cashBalance(accts), 1300);
const streams = [
  { merchant_name: "Pay", frequency: "MONTHLY", average_amount: 3000, next_date: "2026-03-20", is_income: true },
  { merchant_name: "Rent", frequency: "MONTHLY", average_amount: 1400, next_date: "2026-03-15", is_income: false },
];
{
  const ss = safeToSpend(accts, streams, "2026-03-10");
  assert.equal(ss.cash, 1300);
  assert.equal(ss.due, 1400);
  assert.equal(ss.safe, -100);
  assert.equal(ss.payday, "2026-03-20");
  const left = leftThisMonth({ income: 3000, spend: 1500, streams, spent: 300, today: "2026-03-10" });
  assert.ok(left && Math.abs(left.left - (3000 - 1400 - 300 - left.rest)) < 1e-9);
  assert.equal(leftThisMonth({ income: null, spend: 1500, streams, spent: 0, today: "2026-03-10" }), null);
  const idle = idleCash(accts, 500);
  assert.ok(idle && idle.excess === Math.max(0, 1300 - 1500));
  assert.equal(idleCash(accts, 0), null);
}
assert.deepEqual(matchCheck({ country: "GB", match: "Match up to 3%" }, streams, 3000, null), { status: "no-plan" });
assert.deepEqual(matchCheck({ match: "Not sure" }, streams, 3000, null), { status: "not-sure" });
assert.equal(matchCheck({ match: "Match up to 3%" }, streams, 3000, 100).status, "ok");
check("payoff properties", 120, (r) => {
  const balance = int(r, 100, 50000), apr = int(r, 0, 40), payment = int(r, 1, 3000);
  const p = payoff(balance, apr, payment);
  assert.ok(p);
  const monthly = balance * apr / 1200;
  if (payment <= monthly) {
    assert.equal(p.never, true);
    assert.equal(p.months, 0);
    assert.equal(p.interest, 0);
  } else {
    assert.equal(p.never, false);
    assert.ok(p.months >= 1 && p.months <= 1200);
    assert.ok(p.interest >= 0);
    if (p.months < 1200) assert.ok(payment * p.months >= balance + p.interest - payment - 1);
  }
  assert.equal(payoff(balance, null, payment), null);
  assert.equal(payoff(balance, apr, 0), null);
});
assert.equal(sameDollars("about $52", ["$50"]), true);
assert.equal(sameDollars("about $56", ["$50"]), false);
assert.equal(sameDollars("about $99", ["$100"]), true);
assert.equal(sameDollars("no money here", ["$50"]), true);
assert.equal(sameDollars("$50 and $75", ["$50"]), false);

// ---- Chat model choice and provider selection.
assert.deepEqual(chatChoice({ provider: "claude", model: "opus" }, { provider: "codex", model: "gpt" }), { provider: "claude", model: "opus" });
assert.deepEqual(chatChoice(null, { provider: "codex", model: "gpt" }), { provider: "codex", model: "gpt" });
check("favorites bounded and deduped", 80, (r) => {
  const xs = Array.from({ length: int(r, 1, 60) }, () => pick(r, ["claude:a", "claude:b", "codex:x", "claude:a", "", "nope:z"]));
  const out = favoritesOf({ ai_favorites: xs });
  assert.ok(out.length <= 30);
  assert.equal(new Set(out).size, out.length);
  assert.ok(out.every((x) => ["claude:a", "claude:b", "codex:x"].includes(x)));
});
// ---- Source level invariants for recent bug fixes that live in UI or scripts.
const root = new URL("../../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8");
assert.ok(read("scripts/start.mjs").includes("existsSync(nextBin)"), "start installs when next binary is missing");
assert.ok(/isBroke[\s\S]*content-type[\s\S]*json/.test(read("scripts/start.mjs")), "start only treats a JSON first-run answer as broke");
assert.ok(/port[\s\S]*20/.test(read("scripts/start.mjs")) || /for \(let port/.test(read("scripts/start.mjs")), "start probes ports");
assert.ok(read("src/lib/llm/dispatch.ts").includes("No runner for provider"), "unknown model providers are refused");
const loginPage = read("src/app/login/page.tsx");
assert.ok(loginPage.includes("if the email has a code"), "login copy does not promise a code when email has a link");
assert.ok(loginPage.includes("verifyOtp"), "login accepts an email code");
assert.equal(readFileSync(new URL("../../package.json", import.meta.url), "utf8").includes("fast-check"), false);

console.log("properties ok");
