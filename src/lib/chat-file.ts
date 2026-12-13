// What Ask broke may file from a picture. Pure: no database. `node src/lib/chat-file.test.ts` runs it.
// The model proposes. broke checks for a match and asks before anything is saved.
import { createHash } from "node:crypto";
import {
  checkReceipt,
  checkSubscription,
  checkTransaction,
  confirmChoice,
  matchReceipt,
  writePlan,
  type MatchRow,
  type Prior,
  type RejectMessage,
  type StreamRow,
  type WriteResult,
} from "./mcp/writes.ts";

export const FILE_NOTE = `When the user attaches a picture of a receipt, order, charge or subscription and wants it in broke, read the merchant, date, amount and currency from the picture. Do not decide whether it is already saved: broke checks and asks before saving anything. Never say it is saved or already in their accounts. Add one file block, and write nothing after it:
\`\`\`file
{"kind": "receipt", "merchant": "Google", "amount": 5, "currency": "AUD", "date": "2026-12-12", "note": "Google One"}
\`\`\`
kind is receipt, transaction or subscription. receipt keeps the picture with the charge. transaction adds the charge and does not keep the picture. subscription adds a recurring bill: also send frequency (WEEKLY, BIWEEKLY, SEMI_MONTHLY, MONTHLY, QUARTERLY or ANNUALLY) and amount in the home currency. direction for a transaction is out (spent, the default) or in (received). category is optional, an exact name from Categories. Copy the name, amount and currency from the picture, not a placeholder. Do not put the picture inside the block.`;

const FREQ = ["WEEKLY", "BIWEEKLY", "SEMI_MONTHLY", "MONTHLY", "QUARTERLY", "ANNUALLY"] as const;
export type FileKind = "receipt" | "transaction" | "subscription";

/** Stable id for one filing from chat. The same merchant, amount, date and currency is never filed twice. */
export function chatExternalId(kind: string, merchant: string, amount: number, date: string, currency: string | null): string {
  const key = [kind, merchant.trim().toLowerCase(), amount.toFixed(2), date, (currency ?? "").toUpperCase()].join("|");
  return `chat-${createHash("sha256").update(key).digest("hex").slice(0, 40)}`;
}

function text(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().replace(/[\u0000-\u001f]/g, "");
  if (!s || s.length > max) return null;
  return s;
}

function friendly(error: RejectMessage): string {
  if (error === "That date is out of range." || error === "That currency doesn't match your home currency.") return error;
  if (error === "Unknown category." || error === "That category can't be used here." || error === "That category is for money in.") return error;
  return "Couldn't read that picture's details. Ask again with the merchant, amount and date.";
}

const BAD = { ok: false as const, error: "Couldn't read that picture's details. Ask again with the merchant, amount and date." };

export type ReadProposal =
  | { ok: true; kind: "receipt"; input: Record<string, unknown> }
  | { ok: true; kind: "transaction"; input: Record<string, unknown> }
  | { ok: true; kind: "subscription"; input: Record<string, unknown> }
  | { ok: false; error: string };

/** The model's file block, checked the same way as an assistant write. external_id is chosen here, not by the model. */
export function readProposal(raw: unknown, today: string, home: string): ReadProposal {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return BAD;
  const o = raw as Record<string, unknown>;
  const kind: FileKind | null = o.kind === "receipt" || o.kind === "transaction" || o.kind === "subscription" ? o.kind : null;
  const merchant = text(o.merchant, 120);
  const amountRaw = typeof o.amount === "number" ? o.amount : typeof o.amount === "string" && o.amount.trim() ? Number(o.amount) : NaN;
  if (!kind || !merchant || !Number.isFinite(amountRaw)) return BAD;
  const amount = Math.round(amountRaw * 100) / 100;
  const currency = text(o.currency, 3);
  const date = text(o.date, 10);
  const note = o.note == null || o.note === "" ? null : text(o.note, 500);
  if ((o.note != null && o.note !== "" && !note) || (currency && !/^[A-Za-z]{3}$/.test(currency))) return BAD;
  const category = o.category == null || o.category === "" ? null : text(o.category, 80);
  if (o.category != null && o.category !== "" && !category) return BAD;
  const freqRaw = text(o.frequency, 20)?.toUpperCase().replace(/[\s-]+/g, "_");
  const frequency = freqRaw && (FREQ as readonly string[]).includes(freqRaw) ? freqRaw : null;
  const next = text(o.next_date, 10);
  const direction = o.direction === "in" ? "in" : "out";
  const external_id = chatExternalId(kind, merchant, amount, kind === "subscription" ? (next ?? "") : (date ?? ""), currency);
  const common = { external_id, merchant, amount, ...(currency ? { currency: currency.toUpperCase() } : {}), ...(category ? { category } : {}), ...(note ? { note } : {}) };

  if (kind === "receipt") {
    const checked = checkReceipt({ ...common, date }, today);
    if (!checked.ok) return { ok: false, error: friendly(checked.error) };
    return { ok: true, kind, input: { ...common, date: checked.value.date } };
  }
  if (kind === "transaction") {
    const checked = checkTransaction({ ...common, date, direction }, today);
    if (!checked.ok) return { ok: false, error: friendly(checked.error) };
    return { ok: true, kind, input: { ...common, date: checked.value.date, direction: checked.value.direction } };
  }
  const checked = checkSubscription({ ...common, frequency, ...(next ? { next_date: next } : {}) }, today, home);
  if (!checked.ok) return { ok: false, error: friendly(checked.error) };
  return { ok: true, kind, input: { ...common, frequency: checked.value.frequency, ...(checked.value.nextDate ? { next_date: checked.value.nextDate } : {}) } };
}

export type FileAction = "attach" | "review" | "add" | "exists" | "removed" | "ambiguous" | "confirmed" | "blocked";
export type FilePlan = { action: FileAction; canSave: boolean; preview: string };

/** What the confirm card should say. Nothing is written here. */
export function filePlan(o: {
  kind: FileKind;
  ownerId: string;
  prior: Prior | null;
  transactions: MatchRow[];
  receipts: MatchRow[];
  subscriptions: StreamRow[];
  merchant: string;
  amount: number;
  date: string;
}): FilePlan {
  const tool = o.kind === "receipt" ? "add_receipt" : o.kind === "transaction" ? "add_transaction" : "add_subscription";
  const gate = writePlan({ ownerId: o.ownerId, scopes: ["write"], tool, prior: o.prior });
  if (gate === "deny") return { action: "blocked", canSave: false, preview: "Couldn't check that." };
  if (gate === "removed") return { action: "removed", canSave: false, preview: "You removed this one, so it stays off." };
  if (gate === "exists") return { action: "exists", canSave: false, preview: "You already have this." };

  if (o.kind === "subscription") {
    const choice = confirmChoice(o.ownerId, o.subscriptions, o.merchant);
    if (choice.kind === "many") return { action: "ambiguous", canSave: false, preview: "More than one match, so nothing would be saved." };
    if (choice.kind === "one") return { action: "confirmed", canSave: false, preview: "You already track this." };
    return { action: "add", canSave: true, preview: "This isn't in broke yet. It will be added as a subscription." };
  }

  const q = { amount: o.amount, date: o.date, merchant: o.merchant };
  if (o.kind === "transaction") {
    if (matchReceipt(o.ownerId, o.transactions, q)) return { action: "exists", canSave: false, preview: "You already have this charge." };
    return { action: "add", canSave: true, preview: "This isn't in broke yet. It will be added as a transaction." };
  }
  if (matchReceipt(o.ownerId, o.receipts, q)) return { action: "exists", canSave: false, preview: "You already have this receipt." };
  if (matchReceipt(o.ownerId, o.transactions, q)) return { action: "attach", canSave: true, preview: "This matches a charge you already have. The receipt will be added to it." };
  return { action: "review", canSave: true, preview: "This isn't in broke yet. It will go to Receipts to review, and it won't count as spending." };
}

export function savedLine(result: WriteResult, picture: "kept" | "dropped" | "none"): string {
  if (result === "removed") return "You removed this one, so it stays off.";
  if (result === "exists") return "You already have this. Nothing new was added.";
  if (result === "ambiguous") return "More than one match, so nothing was saved.";
  if (result === "confirmed") return "You already track this. Nothing was changed.";
  if (result === "attached") {
    if (picture === "kept") return "Added. The receipt is on the matching charge, with the picture.";
    if (picture === "dropped") return "Added. The receipt is on the matching charge. The picture was too big to keep.";
    return "Added. The receipt is on the matching charge.";
  }
  if (result === "standalone") {
    const base = "Added. It's in Receipts to review, and it isn't counted as spending.";
    if (picture === "kept") return `${base} The picture is kept with it.`;
    if (picture === "dropped") return `${base} The picture was too big to keep.`;
    return base;
  }
  if (result === "created") return "Added.";
  return "Couldn't save that.";
}

export function resultOf(text: string): WriteResult | null {
  try {
    const v = JSON.parse(text) as { result?: unknown };
    if (v.result === "created" || v.result === "exists" || v.result === "removed" || v.result === "attached" || v.result === "standalone" || v.result === "confirmed" || v.result === "ambiguous") return v.result;
  } catch { /* not the write reply */ }
  return null;
}
