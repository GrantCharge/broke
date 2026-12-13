// Pure checks for outside-assistant writes. No database, no server-only, so writes.test.ts runs with plain node.
// A write stores what the assistant sends. The reply is a result code and, sometimes, an id. Never an amount or a name.
import { z } from "zod";
import { cleanName } from "../recurring-find.ts";
import { canWrite } from "./token.ts";

export const WRITE_TOOLS = ["add_transaction", "add_receipt", "add_subscription"] as const;
export type WriteTool = (typeof WRITE_TOOLS)[number];
export const MAX_RECEIPT_BYTES = 1_500_000;
const MAX_RECEIPT_B64 = 2_000_000;

export function isWriteTool(name: string): name is WriteTool {
  return (WRITE_TOOLS as readonly string[]).includes(name);
}

/** Tool names a token may be shown. A read token does not see the add tools. */
export function visibleToolNames(names: readonly string[], scopes: readonly string[]): string[] {
  return canWrite(scopes) ? [...names] : names.filter((n) => !isWriteTool(n));
}

/** False when a read token asks for an add tool. Other tools stay allowed. */
export function callAllowed(scopes: readonly string[], name: string): boolean {
  return !isWriteTool(name) || canWrite(scopes);
}

const REJECT = [
  "Invalid arguments.",
  "Unknown category.",
  "That date is out of range.",
  "That currency doesn't match your home currency.",
  "That file isn't a PDF or an image broke can keep.",
  "That category can't be used here.",
  "That category is for money in.",
  "Couldn't save that.",
  "Unknown tool.",
] as const;
export type RejectMessage = (typeof REJECT)[number];

export class WriteRejected extends Error {
  constructor(message: RejectMessage) {
    super(message);
    this.name = "WriteRejected";
  }
}

/** A fixed message, or null when the error might contain anything the caller sent. */
export function rejectText(e: unknown): RejectMessage | null {
  if (!(e instanceof WriteRejected)) return null;
  return (REJECT as readonly string[]).includes(e.message) ? (e.message as RejectMessage) : null;
}

/** The first schema issue, when it is one of our fixed sentences. Anything else becomes the generic line. */
export function safeIssue(error: { issues: { message: string }[] }): string {
  const msg = error.issues[0]?.message;
  return msg && (REJECT as readonly string[]).includes(msg) ? msg : "Invalid arguments";
}

export type WriteResult = "created" | "exists" | "removed" | "attached" | "standalone" | "confirmed" | "ambiguous";

/** JSON with result and maybe id. No other keys. */
export function resultText(result: WriteResult, id?: string): string {
  const body: { result: WriteResult; id?: string } = { result };
  if (id && result !== "removed" && result !== "ambiguous") body.id = id;
  return JSON.stringify(body);
}

export type Prior = { userId: string; removed: boolean; targetLive: boolean; targetId: string | null };

/**
 * What one write may do. deny: this token cannot add, or the existing row is not the owner's.
 * exists: this external id was already filed and the row is still there.
 * removed: it was filed and then deleted, so it is not filed again.
 * insert: nothing is on file for this id yet.
 */
export function writePlan(o: { ownerId: string; scopes: readonly string[]; tool: string; prior: Prior | null }): "deny" | "exists" | "removed" | "insert" {
  if (!callAllowed(o.scopes, o.tool) || !isWriteTool(o.tool)) return "deny";
  if (o.prior && o.prior.userId !== o.ownerId) return "deny";
  if (!o.prior) return "insert";
  if (o.prior.removed || !o.prior.targetLive) return "removed";
  return "exists";
}

/** The row to insert. user id is always the token owner, never a field the caller sent. */
export function ownedFields(ownerId: string, fields: Record<string, unknown>): Record<string, unknown> {
  const out = { ...fields };
  delete out.user_id;
  delete out.userId;
  out.user_id = ownerId;
  return out;
}

/** The manual account a filing may land on. A synced account is refused. */
export function accountOwned(ownerId: string, account: { userId: string; manual: boolean } | null): boolean {
  return !!account && account.userId === ownerId && account.manual === true;
}

export type Cat = { id: string; userId: string | null; key: string; label: string; kind: "spend" | "income" | "transfer" };

/** A built-in category or one of the owner's, by key or label. Another person's category is ignored. */
export function pickCategory(ownerId: string, want: string, rows: Cat[]): { id: string; kind: Cat["kind"] } | null {
  const wantNorm = want.trim().toLowerCase();
  if (!wantNorm || wantNorm.length > 80) return null;
  const candidates = rows.filter((r) => (r.userId === null || r.userId === ownerId) && (r.key.toLowerCase() === wantNorm || r.label.toLowerCase() === wantNorm));
  const own = candidates.filter((r) => r.userId === ownerId);
  const pool = own.length ? own : candidates.filter((r) => r.userId === null);
  const ids = [...new Map(pool.map((r) => [r.id, r])).values()];
  if (ids.length !== 1) return null;
  return { id: ids[0]!.id, kind: ids[0]!.kind };
}

export function directionOk(kind: Cat["kind"] | null, direction: "out" | "in"): true | "That category can't be used here." | "That category is for money in." {
  if (kind === "transfer") return "That category can't be used here.";
  if (kind === "income" && direction !== "in") return "That category is for money in.";
  return true;
}

export type MatchRow = { id: string; userId: string; amount: number; date: string; merchant: string };

/** One matching charge, or null when there is none or more than one. Rows for anyone else are ignored. */
export function matchReceipt(ownerId: string, rows: MatchRow[], q: { amount: number; date: string; merchant: string }): string | null {
  const day = dayNum(q.date);
  const want = Math.round(q.amount * 100);
  const hits = rows.filter((r) => {
    if (r.userId !== ownerId || !(r.amount > 0)) return false;
    if (Math.abs(Math.round(r.amount * 100) - want) > 1) return false;
    const d = dayNum(r.date);
    if (!Number.isFinite(day) || !Number.isFinite(d) || Math.abs(d - day) > 3) return false;
    return merchantsMatch(r.merchant, q.merchant);
  });
  return hits.length === 1 ? hits[0]!.id : null;
}

export type StreamRow = { id: string; userId: string; merchant: string; status: string | null };

/** none: add one. one: confirm it and do not change it. many: do nothing. */
export function confirmChoice(ownerId: string, rows: StreamRow[], merchant: string): { kind: "none" } | { kind: "one"; id: string } | { kind: "many" } {
  const hits = rows.filter((r) => r.userId === ownerId && r.status !== "TOMBSTONED" && merchantsMatch(r.merchant, merchant));
  if (hits.length === 1) return { kind: "one", id: hits[0]!.id };
  if (hits.length === 0) return { kind: "none" };
  return { kind: "many" };
}

// "apple" matches "apple com bill". A shorter name has to be the whole word, and at least 5 letters, so "uber" does not match "uber eats".
export function merchantsMatch(a: string, b: string): boolean {
  const x = cleanName(a);
  const y = cleanName(b);
  if (!x || !y) return false;
  if (x === y) return true;
  const [short, long] = x.length <= y.length ? [x, y] : [y, x];
  if (short.length < 5) return false;
  return long === short || long.startsWith(`${short} `) || long.endsWith(` ${short}`) || long.includes(` ${short} `);
}

const MEDIA = ["application/pdf", "image/jpeg", "image/png", "image/webp"] as const;
export type Media = (typeof MEDIA)[number];
const FILE_NAME: Record<Media, string> = { "application/pdf": "receipt.pdf", "image/jpeg": "receipt.jpg", "image/png": "receipt.png", "image/webp": "receipt.webp" };
export const fileNameFor = (media: Media) => FILE_NAME[media];

export function decodeReceiptFile(media: string, b64: string): { ok: true; bytes: Uint8Array; media: Media } | { ok: false; error: "That file isn't a PDF or an image broke can keep." } {
  const bad = { ok: false as const, error: "That file isn't a PDF or an image broke can keep." as const };
  if (!(MEDIA as readonly string[]).includes(media)) return bad;
  if (typeof b64 !== "string" || b64.length < 16 || b64.length > MAX_RECEIPT_B64 || b64.length % 4 !== 0) return bad;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return bad;
  const bytes = Buffer.from(b64, "base64");
  if (bytes.length < 12 || bytes.length > MAX_RECEIPT_BYTES) return bad;
  if (!magicOk(media as Media, bytes)) return bad;
  return { ok: true, bytes, media: media as Media };
}

export function fileMatches(media: string, bytes: Uint8Array): media is Media {
  if (!(MEDIA as readonly string[]).includes(media)) return false;
  if (bytes.length < 12 || bytes.length > MAX_RECEIPT_BYTES) return false;
  return magicOk(media as Media, bytes);
}

function magicOk(media: Media, bytes: Uint8Array): boolean {
  if (media === "application/pdf") return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
  if (media === "image/jpeg") return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (media === "image/png") return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  return bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
}

export type TxnFields = {
  externalId: string;
  merchant: string;
  amount: number;
  currency: string | null;
  date: string;
  category: string | null;
  note: string | null;
  direction: "out" | "in";
};
export type ReceiptFields = {
  externalId: string;
  merchant: string;
  amount: number;
  currency: string | null;
  date: string;
  category: string | null;
  note: string | null;
  file: { bytes: Uint8Array; media: Media; name: string } | null;
};
export type SubFields = {
  externalId: string;
  merchant: string;
  amount: number;
  frequency: (typeof FREQ)[number];
  category: string | null;
  nextDate: string | null;
};

type Check<T> = { ok: true; value: T } | { ok: false; error: RejectMessage };

const FREQ = ["WEEKLY", "BIWEEKLY", "SEMI_MONTHLY", "MONTHLY", "QUARTERLY", "ANNUALLY"] as const;
const dayRe = /^(\d{4})-(\d{2})-(\d{2})$/;

function dayNum(d: string): number {
  return Date.parse(`${d}T00:00:00Z`) / 864e5;
}
export function shiftDay(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
}

function text(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.trim().replace(/[\u0000-\u001f]/g, "");
  if (s.length < 1 || s.length > max) return null;
  return s;
}

function externalId(v: unknown): string | null {
  const s = text(v, 200);
  if (!s || /\s/.test(s)) return null;
  return s;
}

function money(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > 1_000_000_000) return null;
  const cents = Math.round(v * 100);
  if (Math.abs(v * 100 - cents) > 1e-6) return null;
  return cents / 100;
}

function currency(v: unknown): string | null | undefined {
  if (v == null || v === "") return null;
  if (typeof v !== "string" || !/^[A-Za-z]{3}$/.test(v)) return undefined;
  return v.toUpperCase();
}

function dayIn(v: unknown, min: string, max: string): string | null {
  if (typeof v !== "string" || !dayRe.test(v)) return null;
  const y = Number(v.slice(0, 4));
  const m = Number(v.slice(5, 7));
  const d = Number(v.slice(8, 10));
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  if (v < min || v > max) return null;
  return v;
}

function note(v: unknown): string | null | undefined {
  if (v == null || v === "") return null;
  if (typeof v !== "string") return undefined;
  const s = v.trim().replace(/[\u0000-\u001f]/g, "");
  if (s.length > 500) return undefined;
  return s || null;
}

function category(v: unknown): string | null | undefined {
  if (v == null || v === "") return null;
  return text(v, 80) ?? undefined;
}

function noOwner(input: Record<string, unknown>): boolean {
  return !("user_id" in input) && !("userId" in input);
}

export function checkTransaction(input: Record<string, unknown>, today: string): Check<TxnFields> {
  if (!noOwner(input)) return { ok: false, error: "Invalid arguments." };
  const externalIdValue = externalId(input.external_id);
  const merchant = text(input.merchant, 120);
  const amount = money(input.amount);
  const cur = currency(input.currency);
  const date = dayIn(input.date, "2000-01-01", shiftDay(today, 1));
  const cat = category(input.category);
  const n = note(input.note);
  const direction = input.direction == null ? "out" : input.direction === "out" || input.direction === "in" ? input.direction : null;
  if (!externalIdValue || !merchant || amount == null || cur === undefined || !date || cat === undefined || n === undefined || !direction) {
    return { ok: false, error: !date && typeof input.date === "string" ? "That date is out of range." : "Invalid arguments." };
  }
  return { ok: true, value: { externalId: externalIdValue, merchant, amount, currency: cur, date, category: cat, note: n, direction } };
}

export function checkReceipt(input: Record<string, unknown>, today: string): Check<ReceiptFields> {
  if (!noOwner(input)) return { ok: false, error: "Invalid arguments." };
  const externalIdValue = externalId(input.external_id);
  const merchant = text(input.merchant, 120);
  const amount = money(input.amount);
  const cur = currency(input.currency);
  const date = dayIn(input.date, "2000-01-01", shiftDay(today, 1));
  const cat = category(input.category);
  const n = note(input.note);
  if (!externalIdValue || !merchant || amount == null || cur === undefined || !date || cat === undefined || n === undefined) {
    return { ok: false, error: !date && typeof input.date === "string" ? "That date is out of range." : "Invalid arguments." };
  }
  let file: ReceiptFields["file"] = null;
  if (input.file != null) {
    if (!input.file || typeof input.file !== "object" || Array.isArray(input.file)) return { ok: false, error: "Invalid arguments." };
    const f = input.file as { media_type?: unknown; data_base64?: unknown };
    if (typeof f.media_type !== "string" || typeof f.data_base64 !== "string") return { ok: false, error: "Invalid arguments." };
    const decoded = decodeReceiptFile(f.media_type, f.data_base64);
    if (!decoded.ok) return decoded;
    file = { bytes: decoded.bytes, media: decoded.media, name: fileNameFor(decoded.media) };
  }
  return { ok: true, value: { externalId: externalIdValue, merchant, amount, currency: cur, date, category: cat, note: n, file } };
}

export function checkSubscription(input: Record<string, unknown>, today: string, home: string): Check<SubFields> {
  if (!noOwner(input)) return { ok: false, error: "Invalid arguments." };
  const externalIdValue = externalId(input.external_id);
  const merchant = text(input.merchant, 120);
  const amount = money(input.amount);
  const cur = currency(input.currency);
  const cat = category(input.category);
  const frequency = (FREQ as readonly string[]).includes(input.frequency as string) ? (input.frequency as SubFields["frequency"]) : null;
  const next = input.next_date == null || input.next_date === "" ? null : dayIn(input.next_date, "2000-01-01", shiftDay(today, 400));
  if (!externalIdValue || !merchant || amount == null || cur === undefined || cat === undefined || !frequency || (input.next_date != null && input.next_date !== "" && !next)) {
    return { ok: false, error: "Invalid arguments." };
  }
  const homeCode = /^[A-Za-z]{3}$/.test(home) ? home.toUpperCase() : "USD";
  if (cur && cur !== homeCode) return { ok: false, error: "That currency doesn't match your home currency." };
  return { ok: true, value: { externalId: externalIdValue, merchant, amount, frequency, category: cat, nextDate: next } };
}

export function signedAmount(amount: number, direction: "out" | "in"): number {
  return direction === "out" ? amount : -amount;
}

const external = z.string().min(1).max(200).describe("The email message id, or another id you choose. The same id is never filed twice.");
const merchant = z.string().min(1).max(120).describe("Who was paid, or who paid.");
const amount = z.number().positive().max(1_000_000_000).describe("A positive amount with at most 2 decimal places.");
const currencyField = z.string().regex(/^[A-Za-z]{3}$/).optional().describe("ISO currency code, such as AUD. Omit it for the home currency.");
const dateField = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("YYYY-MM-DD.");
const categoryField = z.string().min(1).max(80).optional().describe("A category name or key, such as Groceries. Omit it if you are not sure.");
const noteField = z.string().max(500).optional().describe("A short note. Optional.");

export const addTransactionSchema = z.strictObject({
  external_id: external,
  merchant,
  amount,
  currency: currencyField,
  date: dateField,
  category: categoryField,
  note: noteField,
  direction: z.enum(["out", "in"]).optional().describe("out is money spent, the default. in is money received, or a refund."),
});

export const addReceiptSchema = z.strictObject({
  external_id: external,
  merchant,
  amount,
  currency: currencyField,
  date: dateField,
  category: categoryField,
  note: noteField,
  file: z.strictObject({
    media_type: z.enum(MEDIA).describe("application/pdf, image/jpeg, image/png or image/webp."),
    data_base64: z.string().min(16).max(MAX_RECEIPT_B64).describe("The file, base64, at most 1.5 MB."),
  }).optional().describe("The receipt file. Optional when the key fields are enough."),
});

export const addSubscriptionSchema = z.strictObject({
  external_id: external,
  merchant,
  amount: amount.describe("A positive amount in the home currency, with at most 2 decimal places."),
  currency: currencyField.describe("Must be the home currency when you send it. Omit it to use the home currency."),
  frequency: z.enum(FREQ).describe("WEEKLY, BIWEEKLY, SEMI_MONTHLY, MONTHLY, QUARTERLY or ANNUALLY."),
  category: categoryField.describe("Bills & utilities files a bill. Other names file a subscription."),
  next_date: dateField.optional().describe("The next charge, YYYY-MM-DD. Optional."),
});

export const WRITE_TOOL_DOCS: { name: WriteTool; description: string; schema: z.ZodObject }[] = [
  {
    name: "add_transaction",
    description: "Add one manual transaction for a purchase, refund or bill that is not already in the bank feed. It is filed on an Outside assistant account and marked as added by this token. It cannot edit or delete anything already saved. The reply is JSON with result (created, exists or removed) and sometimes id. No amounts or names are returned. If this external_id was already filed, or the person removed it, nothing new is added.",
    schema: addTransactionSchema,
  },
  {
    name: "add_receipt",
    description: "File a receipt. If one existing transaction matches the merchant, amount (within 1 cent) and date (within 3 days), the receipt is attached to it and that transaction is not changed. Otherwise the receipt is saved on its own for review and is not counted as spending. Send the key fields. The file is optional: PDF, JPEG, PNG or WebP, at most 1.5 MB. The reply is JSON with result (attached, standalone, exists or removed) and sometimes id. No amounts or names are returned. The same external_id is never filed twice.",
    schema: addReceiptSchema,
  },
  {
    name: "add_subscription",
    description: "Add a recurring subscription or bill, or confirm one that is already there without changing it. Amount is in the home currency. Category Bills & utilities files a bill. A loan payment uses Loan payments. Anything else files a subscription. The reply is JSON with result (created, confirmed, exists, removed or ambiguous) and sometimes id. No amounts or names are returned. ambiguous means more than one match, and nothing was saved. The same external_id is never filed twice.",
    schema: addSubscriptionSchema,
  },
];
