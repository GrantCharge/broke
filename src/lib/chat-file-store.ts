import "server-only";
import { filePlan, readProposal, resultOf, savedLine, type FileKind } from "@/lib/chat-file";
import { addReceipt, addSubscription, addTransaction } from "@/lib/mcp/write-store";
import { decodeReceiptFile, rejectText, shiftDay, type MatchRow, type Prior, type StreamRow } from "@/lib/mcp/writes";
import { briefError, parseImages } from "@/lib/pictures";
import { createAdminClient } from "@/utils/supabase/admin";

export type FileAnswer = { line: string; canSave: boolean; saved: boolean };

const whoFor = (ownerId: string) => ({ ownerId, scopes: ["write"] as const, token: { id: null as string | null, name: "broke ai" } });

function fail(error: { code?: string } | null): never {
  console.error("[broke] file:", error?.code ?? "unknown");
  throw new Error("file");
}

async function priorOf(ownerId: string, kind: FileKind, externalId: string): Promise<Prior | null> {
  const tool = kind === "receipt" ? "add_receipt" : kind === "transaction" ? "add_transaction" : "add_subscription";
  const db = createAdminClient();
  const { data, error } = await db.from("mcp_writes").select("user_id, target_id, removed_at").eq("user_id", ownerId).eq("tool", tool).eq("external_id", externalId).maybeSingle();
  if (error) fail(error);
  if (!data) return null;
  const targetId = (data.target_id as string | null) ?? null;
  let targetLive = false;
  if (targetId && !data.removed_at) {
    const table = kind === "transaction" ? "transactions" : kind === "receipt" ? "receipts" : "recurring";
    const live = await db.from(table).select("id, user_id").eq("id", targetId).eq("user_id", ownerId).maybeSingle();
    if (live.error) fail(live.error);
    targetLive = live.data?.user_id === ownerId;
  }
  return { userId: data.user_id as string, removed: !!data.removed_at, targetLive, targetId };
}

async function near(ownerId: string, table: "transactions" | "receipts", amount: number, date: string): Promise<MatchRow[]> {
  const db = createAdminClient();
  const merchantCol = table === "transactions" ? "merchant_name, name" : "merchant";
  const found = await db.from(table).select(`id, user_id, amount, date, ${merchantCol}`).eq("user_id", ownerId).gte("date", shiftDay(date, -3)).lte("date", shiftDay(date, 3)).gte("amount", amount - 0.02).lte("amount", amount + 0.02);
  if (found.error) fail(found.error);
  return (found.data ?? []).map((t) => {
    const row = t as unknown as { id: string; user_id: string; amount: number; date: string; merchant?: string; merchant_name?: string | null; name?: string };
    return {
      id: row.id,
      userId: row.user_id,
      amount: Number(row.amount),
      date: row.date,
      merchant: table === "transactions" ? (row.merchant_name || row.name || "") : (row.merchant || ""),
    };
  });
}

async function streams(ownerId: string): Promise<StreamRow[]> {
  const { data, error } = await createAdminClient().from("recurring").select("id, user_id, merchant_name, status").eq("user_id", ownerId);
  if (error) fail(error);
  return (data ?? []).map((s) => ({ id: s.id as string, userId: s.user_id as string, merchant: s.merchant_name as string, status: (s.status as string | null) ?? null }));
}

function pictureOf(image: unknown): { file?: { media_type: string; data_base64: string }; picture: "kept" | "dropped" | "none" } {
  if (image == null || image === "") return { picture: "none" };
  const img = typeof image === "string" ? parseImages([image])[0] : undefined;
  if (!img) return { picture: "dropped" };
  const decoded = decodeReceiptFile(img.mime, img.data);
  if (!decoded.ok) return { picture: "dropped" };
  return { file: { media_type: decoded.media, data_base64: img.data }, picture: "kept" };
}

async function write(kind: FileKind, ownerId: string, input: Record<string, unknown>, today: string, home: string): Promise<string> {
  const who = whoFor(ownerId);
  const run = (row: Record<string, unknown>) => kind === "receipt" ? addReceipt(who, row, today) : kind === "transaction" ? addTransaction(who, row, today) : addSubscription(who, row, today, home);
  try {
    return await run(input);
  } catch (e) {
    const msg = rejectText(e);
    if (input.category && (msg === "Unknown category." || msg === "That category can't be used here." || msg === "That category is for money in.")) {
      const again = { ...input };
      delete again.category;
      return await run(again);
    }
    throw e;
  }
}

/** Check a proposed filing, and save it only when save is set and the check says it can. */
export async function previewOrSave(o: { userId: string; proposal: unknown; today: string; home: string; save: boolean; image?: unknown }): Promise<FileAnswer> {
  const read = readProposal(o.proposal, o.today, o.home);
  if (!read.ok) return { line: read.error, canSave: false, saved: false };
  const externalId = read.input.external_id as string;
  const merchant = read.input.merchant as string;
  const amount = read.input.amount as number;
  const date = (read.input.date as string | undefined) ?? (read.input.next_date as string | undefined) ?? o.today;
  const [prior, transactions, receipts, subscriptions] = await Promise.all([
    priorOf(o.userId, read.kind, externalId),
    read.kind === "subscription" ? Promise.resolve([] as MatchRow[]) : near(o.userId, "transactions", amount, date),
    read.kind === "receipt" ? near(o.userId, "receipts", amount, date) : Promise.resolve([] as MatchRow[]),
    read.kind === "subscription" ? streams(o.userId) : Promise.resolve([] as StreamRow[]),
  ]);
  const plan = filePlan({ kind: read.kind, ownerId: o.userId, prior, transactions, receipts, subscriptions, merchant, amount, date });
  if (!o.save || !plan.canSave) return { line: plan.preview, canSave: plan.canSave, saved: false };

  const shot = read.kind === "receipt" ? pictureOf(o.image) : { picture: "none" as const };
  const input = shot.file ? { ...read.input, file: shot.file } : read.input;
  try {
    const text = await write(read.kind, o.userId, input, o.today, o.home);
    const result = resultOf(text);
    if (!result) return { line: "Couldn't save that.", canSave: false, saved: false };
    return { line: savedLine(result, shot.picture), canSave: false, saved: result === "created" || result === "attached" || result === "standalone" };
  } catch (e) {
    const msg = rejectText(e);
    if (msg) return { line: msg === "Unknown category." ? "Couldn't save that." : msg, canSave: false, saved: false };
    console.error("[broke] file:", briefError(e));
    return { line: "Couldn't save that. Try again in a moment.", canSave: false, saved: false };
  }
}
