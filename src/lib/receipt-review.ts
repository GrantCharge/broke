import "server-only";
import { ensureRates } from "@/lib/fx";
import { displayName, fmtFor } from "@/lib/format";
import { assistantAccount } from "@/lib/mcp/write-store";
import {
  createSpendingLine,
  flagsFor,
  matchWhy,
  rankMatches,
  rateBook,
  type Charge,
  type RateBook,
} from "@/lib/receipt-match";
import { createAdminClient } from "@/utils/supabase/admin";

export type Incoming = {
  key: string;
  accountId: string;
  date: string;
  amount: number;
  name: string;
  merchant: string | null;
};

type TxnRow = {
  id: string;
  date: string;
  amount: number | string;
  name: string;
  merchant_name: string | null;
  custom_name: string | null;
  note: string | null;
  currency: string | null;
  account_id: string;
  pending?: boolean;
  ignored?: boolean;
  manual?: boolean;
};

function fail(error: { code?: string; message?: string } | null): never {
  console.error("[broke] receipt:", error?.code ?? "unknown");
  throw new Error("receipt");
}

const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);

function chunks<T>(xs: T[], n: number) {
  return Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, (i + 1) * n));
}

async function homeOf(userId: string): Promise<string> {
  const { data, error } = await createAdminClient().auth.admin.getUserById(userId);
  if (error || !data.user) return "USD";
  const profile = data.user.user_metadata?.profile as { country?: string; currency?: string } | undefined;
  return fmtFor(profile).currency.toUpperCase();
}

async function accountCurrencies(ids: string[]): Promise<Map<string, string | null>> {
  const map = new Map<string, string | null>();
  const db = createAdminClient();
  const groups = chunks([...new Set(ids)], 200).filter((c) => c.length);
  const results = await Promise.all(groups.map((c) => db.from("accounts").select("id, currency").in("id", c)));
  for (const { data, error } of results) {
    if (error) fail(error);
    for (const a of data ?? []) map.set(a.id as string, (a.currency as string | null) ?? null);
  }
  return map;
}

function asCharge(row: TxnRow, accounts: Map<string, string | null>, id = row.id): Charge {
  const merchant = [row.custom_name, row.merchant_name, row.name, row.note].filter(Boolean).join(" ");
  const currency = row.currency || accounts.get(row.account_id) || null;
  return { id, merchant, amount: Number(row.amount), currency, date: row.date };
}

async function bookFor(currencies: string[], from: string, to: string): Promise<RateBook> {
  const quotes = [...new Set(currencies.map((c) => c.toUpperCase()).filter((c) => c && c !== "EUR"))];
  if (!quotes.length) return (a, b) => (a.toUpperCase() === b.toUpperCase() ? 1 : null);
  const db = createAdminClient();
  await ensureRates(db);
  const { data, error } = await db.from("exchange_rates").select("date, quote, rate").eq("base", "EUR").in("quote", quotes).gte("date", addDays(from, -40)).lte("date", addDays(to, 7));
  if (error) fail(error);
  return rateBook((data ?? []).map((r) => ({ date: r.date as string, quote: r.quote as string, rate: Number(r.rate) })));
}

function labelOf(c: unknown): string | null {
  const row = Array.isArray(c) ? c[0] : c;
  if (!row || typeof row !== "object" || !("label" in row)) return null;
  return typeof row.label === "string" ? row.label : null;
}

export type MatchCard = { id: string; name: string; date: string; amount: number; currency: string | null; why: string };
export type ReviewReceipt = { merchant: string; amount: number; currency: string | null; date: string };

/** Suggested charges for one receipt still in review, and the line for adding it as spending. */
export async function listMatches(userId: string, receiptId: string): Promise<{ matches: MatchCard[]; createLine: string; closed: boolean; receipt: ReviewReceipt | null }> {
  const db = createAdminClient();
  const { data, error } = await db.from("receipts").select("id, user_id, transaction_id, merchant, amount, currency, date, note, category:categories(label)").eq("id", receiptId).eq("user_id", userId).maybeSingle();
  if (error) fail(error);
  if (!data) return { matches: [], createLine: "That receipt isn't in your accounts.", closed: true, receipt: null };
  const category = labelOf(data.category);
  const currency = (data.currency as string | null) ?? null;
  const receipt = { merchant: data.merchant as string, amount: Number(data.amount), currency, date: data.date as string };
  if (data.transaction_id) return { matches: [], createLine: "This receipt is already reviewed.", closed: true, receipt };

  const since = addDays(data.date as string, -10);
  const until = addDays(data.date as string, 10);
  const [home, txns] = await Promise.all([
    homeOf(userId),
    db.from("transactions").select("id, date, amount, name, merchant_name, custom_name, note, currency, account_id, pending, ignored").eq("user_id", userId).gte("date", since).lte("date", until).order("date", { ascending: false }).limit(500),
  ]);
  if (txns.error) fail(txns.error);
  const rows = ((txns.data ?? []) as TxnRow[]).filter((t) => !t.ignored);
  const accounts = await accountCurrencies(rows.map((t) => t.account_id));
  const needle: Charge = {
    id: data.id as string,
    merchant: [data.merchant, data.note].filter(Boolean).join(" "),
    amount: Number(data.amount),
    currency,
    date: data.date as string,
  };
  const codes = [currency, home, ...rows.map((t) => t.currency || accounts.get(t.account_id) || home)].filter((c): c is string => !!c);
  const rate = await bookFor(codes, since, until);
  const hits = rankMatches(needle, rows.map((t) => asCharge(t, accounts)), home, rate);
  const byId = new Map(rows.map((t) => [t.id, t]));
  const matches = hits.flatMap((h) => {
    const t = byId.get(h.id);
    if (!t) return [];
    const cur = t.currency || accounts.get(t.account_id) || null;
    return [{ id: t.id, name: displayName(t), date: t.date, amount: Number(t.amount), currency: cur, why: matchWhy(h) }];
  });
  const hasRate = !currency || currency.toUpperCase() === home || rate(currency, home, data.date as string) != null;
  return { matches, createLine: createSpendingLine({ currency, home, category, hasRate }), closed: false, receipt };
}

/** Attach the receipt to a charge, or file it as spending. Either way it leaves the review list. */
export async function approveReceipt(userId: string, receiptId: string, body: { transactionId?: unknown; create?: unknown }): Promise<{ ok: boolean; line: string }> {
  const db = createAdminClient();
  const { data, error } = await db.from("receipts").select("id, transaction_id, merchant, amount, currency, date, note, category_id, assistant_name").eq("id", receiptId).eq("user_id", userId).maybeSingle();
  if (error) fail(error);
  if (!data) return { ok: false, line: "That receipt isn't in your accounts." };
  if (data.transaction_id) return { ok: false, line: "This receipt is already reviewed." };

  if (typeof body.transactionId === "string") return attach(userId, receiptId, body.transactionId);
  if (body.create === true) return createSpending(userId, data);
  return { ok: false, line: "Pick a charge, or add it as spending." };
}

async function attach(userId: string, receiptId: string, transactionId: string): Promise<{ ok: boolean; line: string }> {
  const db = createAdminClient();
  const txn = await db.from("transactions").select("id").eq("id", transactionId).eq("user_id", userId).maybeSingle();
  if (txn.error) fail(txn.error);
  if (!txn.data) return { ok: false, line: "That charge isn't in your accounts." };
  const upd = await db.from("receipts").update({ transaction_id: transactionId }).eq("id", receiptId).eq("user_id", userId).is("transaction_id", null).select("id");
  if (upd.error) fail(upd.error);
  if (!upd.data?.length) return { ok: false, line: "This receipt is already reviewed." };
  return { ok: true, line: "Approved. The receipt is on that charge." };
}

async function createSpending(userId: string, receipt: {
  id: string;
  merchant: string;
  amount: number | string;
  currency: string | null;
  date: string;
  note: string | null;
  category_id: string | null;
  assistant_name: string;
}): Promise<{ ok: boolean; line: string }> {
  const db = createAdminClient();
  const home = await homeOf(userId);
  const foreign = receipt.currency && receipt.currency.toUpperCase() !== home ? receipt.currency.toUpperCase() : null;
  const accountId = await assistantAccount(userId, foreign);
  const base = {
    user_id: userId,
    account_id: accountId,
    date: receipt.date,
    amount: Number(receipt.amount),
    name: receipt.merchant,
    merchant_name: receipt.merchant,
    note: receipt.note,
    manual: true,
    assistant_name: receipt.assistant_name,
    currency: foreign,
    ignored: false,
    pending: false,
  };
  let ins = await db.from("transactions").insert({ ...base, category_id: receipt.category_id }).select("id").single();
  if (ins.error?.code === "23503" && receipt.category_id) ins = await db.from("transactions").insert({ ...base, category_id: null }).select("id").single();
  if (ins.error || !ins.data) fail(ins.error);
  const id = ins.data.id as string;
  const upd = await db.from("receipts").update({ transaction_id: id }).eq("id", receipt.id).eq("user_id", userId).is("transaction_id", null).select("id");
  if (upd.error || !upd.data?.length) {
    await db.from("transactions").delete().eq("id", id).eq("user_id", userId);
    if (upd.error) fail(upd.error);
    return { ok: false, line: "This receipt is already reviewed." };
  }
  return { ok: true, line: "Approved. It's counted as spending." };
}

/**
 * Fresh bank rows that match a manual transaction filed from an approved receipt.
 * The caller sets ignored and duplicate_of so the new row is not counted as well.
 */
export async function duplicateMarks(userId: string, incoming: Incoming[]): Promise<Map<string, string>> {
  const rows = incoming.filter((t) => t.accountId && t.key && t.date);
  if (!rows.length) return new Map();
  const dates = rows.map((t) => t.date).sort();
  const since = addDays(dates[0], -10);
  const until = addDays(dates[dates.length - 1], 10);
  const db = createAdminClient();
  const filedQ = await db.from("transactions").select("id, date, amount, name, merchant_name, custom_name, note, currency, account_id").eq("user_id", userId).eq("manual", true).gte("date", since).lte("date", until).limit(1000);
  if (filedQ.error) fail(filedQ.error);
  const manuals = (filedQ.data ?? []) as TxnRow[];
  if (!manuals.length) return new Map();
  const linked = new Set<string>();
  const recLists = await Promise.all(chunks(manuals.map((t) => t.id), 200).map((c) => db.from("receipts").select("transaction_id").eq("user_id", userId).in("transaction_id", c)));
  for (const recs of recLists) {
    if (recs.error) fail(recs.error);
    for (const r of recs.data ?? []) if (r.transaction_id) linked.add(r.transaction_id as string);
  }
  const filed = manuals.filter((t) => linked.has(t.id));
  if (!filed.length) return new Map();

  const [accounts, home] = await Promise.all([
    accountCurrencies([...rows.map((t) => t.accountId), ...filed.map((t) => t.account_id)]),
    homeOf(userId),
  ]);
  const incomingCharges: Charge[] = rows.map((t) => ({
    id: t.key,
    merchant: [t.merchant, t.name].filter(Boolean).join(" "),
    amount: t.amount,
    currency: accounts.get(t.accountId) || null,
    date: t.date,
  }));
  const filedCharges = filed.map((t) => asCharge(t, accounts));
  const codes = [home, ...incomingCharges.map((t) => t.currency), ...filedCharges.map((t) => t.currency)].filter((c): c is string => !!c);
  const rate = await bookFor(codes, since, until);
  const marks = new Map<string, string>();
  for (const f of flagsFor(incomingCharges, filedCharges, home, rate)) marks.set(f.id, f.duplicateOf);
  return marks;
}
