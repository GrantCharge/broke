import "server-only";
import { createAdminClient } from "@/utils/supabase/admin";
import {
  accountOwned,
  checkReceipt,
  checkSubscription,
  checkTransaction,
  confirmChoice,
  directionOk,
  matchReceipt,
  ownedFields,
  pickCategory,
  resultText,
  shiftDay,
  signedAmount,
  writePlan,
  WriteRejected,
  type Cat,
  type Prior,
  type WriteResult,
} from "@/lib/mcp/writes";

type Token = { id: string | null; name: string };
type Who = { ownerId: string; scopes: readonly string[]; token: Token };

function fail(error: { code?: string; message?: string } | null): never {
  console.error("[broke] mcp write:", error?.code ?? "unknown");
  throw new Error("write");
}

async function priorOf(ownerId: string, tool: string): Promise<(externalId: string) => Promise<Prior | null>> {
  return async (externalId: string) => {
    const db = createAdminClient();
    const { data, error } = await db.from("mcp_writes").select("user_id, target_id, removed_at").eq("user_id", ownerId).eq("tool", tool).eq("external_id", externalId).maybeSingle();
    if (error) fail(error);
    if (!data) return null;
    const targetId = (data.target_id as string | null) ?? null;
    let targetLive = false;
    if (targetId && !data.removed_at) {
      const table = tool === "add_transaction" ? "transactions" : tool === "add_receipt" ? "receipts" : "recurring";
      const live = await db.from(table).select("id, user_id").eq("id", targetId).eq("user_id", ownerId).maybeSingle();
      if (live.error) fail(live.error);
      targetLive = live.data?.user_id === ownerId;
    }
    return { userId: data.user_id as string, removed: !!data.removed_at, targetLive, targetId };
  };
}

async function remember(ownerId: string, tool: string, externalId: string, tokenId: string | null, targetId: string) {
  const { error } = await createAdminClient().from("mcp_writes").insert({ user_id: ownerId, tool, external_id: externalId, token_id: tokenId, target_id: targetId });
  if (error && error.code !== "23505") fail(error);
}

function finish(action: "exists" | "removed", prior: Prior | null): string {
  if (action === "removed" || !prior?.targetId) return resultText("removed");
  return resultText("exists", prior.targetId);
}

async function gate(who: Who, tool: "add_transaction" | "add_receipt" | "add_subscription", externalId: string): Promise<{ insert: true } | { insert: false; text: string }> {
  const prior = await (await priorOf(who.ownerId, tool))(externalId);
  const action = writePlan({ ownerId: who.ownerId, scopes: who.scopes, tool, prior });
  if (action === "deny") throw new WriteRejected("Unknown tool.");
  if (action === "insert") return { insert: true };
  return { insert: false, text: finish(action, prior) };
}

async function existingId(table: "transactions" | "receipts" | "recurring", ownerId: string, externalId: string): Promise<string | null> {
  const { data, error } = await createAdminClient().from(table).select("id, user_id").eq("user_id", ownerId).eq("external_id", externalId).maybeSingle();
  if (error) fail(error);
  if (!data) return null;
  if (data.user_id !== ownerId) throw new WriteRejected("Couldn't save that.");
  return data.id as string;
}

async function categoryOf(ownerId: string, want: string | null): Promise<{ id: string; kind: Cat["kind"] } | null> {
  if (!want) return null;
  const { data, error } = await createAdminClient().from("categories").select("id, user_id, key, label, kind").or(`user_id.is.null,user_id.eq.${ownerId}`);
  if (error) fail(error);
  const rows = (data ?? []).map((r) => ({ id: r.id as string, userId: (r.user_id as string | null) ?? null, key: r.key as string, label: r.label as string, kind: r.kind as Cat["kind"] }));
  const picked = pickCategory(ownerId, want, rows);
  if (!picked) throw new WriteRejected("Unknown category.");
  return picked;
}

/** One manual account per currency, created once. A synced account is never used. */
export async function assistantAccount(ownerId: string, currency: string | null): Promise<string> {
  const db = createAdminClient();
  const key = currency ? `broke-assistant:${ownerId}:${currency}` : `broke-assistant:${ownerId}`;
  const read = async () => {
    const { data, error } = await db.from("accounts").select("id, user_id, manual").eq("plaid_account_id", key).maybeSingle();
    if (error) fail(error);
    return data;
  };
  const found = await read();
  if (found) {
    if (!accountOwned(ownerId, { userId: found.user_id as string, manual: found.manual === true })) throw new WriteRejected("Couldn't save that.");
    return found.id as string;
  }
  const row = ownedFields(ownerId, {
    name: currency ? `Outside assistant (${currency})` : "Outside assistant",
    type: "depository",
    subtype: "cash",
    current_balance: 0,
    manual: true,
    plaid_account_id: key,
    currency,
  });
  if (row.user_id !== ownerId) throw new WriteRejected("Couldn't save that.");
  const ins = await db.from("accounts").insert(row).select("id, user_id, manual").single();
  if (ins.error?.code === "23505") {
    const again = await read();
    if (again && accountOwned(ownerId, { userId: again.user_id as string, manual: again.manual === true })) return again.id as string;
    throw new WriteRejected("Couldn't save that.");
  }
  if (ins.error || !ins.data || !accountOwned(ownerId, { userId: ins.data.user_id as string, manual: ins.data.manual === true })) fail(ins.error);
  return ins.data.id as string;
}

function bytea(bytes: Uint8Array): string {
  return `\\x${Buffer.from(bytes).toString("hex")}`;
}

export async function addTransaction(who: Who, input: Record<string, unknown>, today: string): Promise<string> {
  const checked = checkTransaction(input, today);
  if (!checked.ok) throw new WriteRejected(checked.error);
  const f = checked.value;
  const opened = await gate(who, "add_transaction", f.externalId);
  if (!opened.insert) return opened.text;
  const already = await existingId("transactions", who.ownerId, f.externalId);
  if (already) {
    await remember(who.ownerId, "add_transaction", f.externalId, who.token.id, already);
    return resultText("exists", already);
  }
  const cat = await categoryOf(who.ownerId, f.category);
  const dir = directionOk(cat?.kind ?? null, f.direction);
  if (dir !== true) throw new WriteRejected(dir);
  const accountId = await assistantAccount(who.ownerId, f.currency);
  const row = ownedFields(who.ownerId, {
    account_id: accountId,
    date: f.date,
    amount: signedAmount(f.amount, f.direction),
    name: f.merchant,
    merchant_name: f.merchant,
    category_id: cat?.id ?? null,
    note: f.note,
    manual: true,
    currency: f.currency,
    assistant_name: who.token.name,
    external_id: f.externalId,
    token_id: who.token.id,
  });
  if (row.user_id !== who.ownerId) throw new WriteRejected("Couldn't save that.");
  const ins = await createAdminClient().from("transactions").insert(row).select("id, user_id").single();
  if (ins.error?.code === "23505") {
    const id = await existingId("transactions", who.ownerId, f.externalId);
    if (!id) fail(ins.error);
    await remember(who.ownerId, "add_transaction", f.externalId, who.token.id, id);
    return resultText("exists", id);
  }
  if (ins.error || !ins.data || ins.data.user_id !== who.ownerId) fail(ins.error);
  await remember(who.ownerId, "add_transaction", f.externalId, who.token.id, ins.data.id as string);
  return resultText("created", ins.data.id as string);
}

export async function addReceipt(who: Who, input: Record<string, unknown>, today: string): Promise<string> {
  const checked = checkReceipt(input, today);
  if (!checked.ok) throw new WriteRejected(checked.error);
  const f = checked.value;
  const opened = await gate(who, "add_receipt", f.externalId);
  if (!opened.insert) return opened.text;
  const already = await existingId("receipts", who.ownerId, f.externalId);
  if (already) {
    await remember(who.ownerId, "add_receipt", f.externalId, who.token.id, already);
    return resultText("exists", already);
  }
  const cat = await categoryOf(who.ownerId, f.category);
  if (cat) {
    const dir = directionOk(cat.kind, "out");
    if (dir !== true) throw new WriteRejected(dir);
  }
  const from = shiftDay(f.date, -3);
  const to = shiftDay(f.date, 3);
  const db = createAdminClient();
  const found = await db.from("transactions").select("id, user_id, amount, date, merchant_name, name").eq("user_id", who.ownerId).gte("date", from).lte("date", to).gte("amount", f.amount - 0.02).lte("amount", f.amount + 0.02);
  if (found.error) fail(found.error);
  const transactionId = matchReceipt(who.ownerId, (found.data ?? []).map((t) => ({
    id: t.id as string,
    userId: t.user_id as string,
    amount: Number(t.amount),
    date: t.date as string,
    merchant: (t.merchant_name as string | null) || (t.name as string),
  })), { amount: f.amount, date: f.date, merchant: f.merchant });
  const row = ownedFields(who.ownerId, {
    transaction_id: transactionId,
    external_id: f.externalId,
    merchant: f.merchant,
    amount: f.amount,
    currency: f.currency,
    date: f.date,
    note: f.note,
    category_id: cat?.id ?? null,
    file_name: f.file?.name ?? null,
    media_type: f.file?.media ?? null,
    file_bytes: f.file ? bytea(f.file.bytes) : null,
    assistant_name: who.token.name,
    token_id: who.token.id,
  });
  if (row.user_id !== who.ownerId) throw new WriteRejected("Couldn't save that.");
  const ins = await db.from("receipts").insert(row).select("id, user_id").single();
  if (ins.error?.code === "23505") {
    const id = await existingId("receipts", who.ownerId, f.externalId);
    if (!id) fail(ins.error);
    await remember(who.ownerId, "add_receipt", f.externalId, who.token.id, id);
    return resultText("exists", id);
  }
  if (ins.error || !ins.data || ins.data.user_id !== who.ownerId) fail(ins.error);
  await remember(who.ownerId, "add_receipt", f.externalId, who.token.id, ins.data.id as string);
  const result: WriteResult = transactionId ? "attached" : "standalone";
  return resultText(result, ins.data.id as string);
}

export async function addSubscription(who: Who, input: Record<string, unknown>, today: string, home: string): Promise<string> {
  const checked = checkSubscription(input, today, home);
  if (!checked.ok) throw new WriteRejected(checked.error);
  const f = checked.value;
  const opened = await gate(who, "add_subscription", f.externalId);
  if (!opened.insert) return opened.text;
  const already = await existingId("recurring", who.ownerId, f.externalId);
  if (already) {
    await remember(who.ownerId, "add_subscription", f.externalId, who.token.id, already);
    return resultText("exists", already);
  }
  const cat = await categoryOf(who.ownerId, f.category);
  if (cat) {
    const dir = directionOk(cat.kind, "out");
    if (dir !== true) throw new WriteRejected(dir);
  }
  const db = createAdminClient();
  const streams = await db.from("recurring").select("id, user_id, merchant_name, status").eq("user_id", who.ownerId);
  if (streams.error) fail(streams.error);
  const choice = confirmChoice(who.ownerId, (streams.data ?? []).map((s) => ({
    id: s.id as string,
    userId: s.user_id as string,
    merchant: s.merchant_name as string,
    status: (s.status as string | null) ?? null,
  })), f.merchant);
  if (choice.kind === "many") return resultText("ambiguous");
  if (choice.kind === "one") {
    await remember(who.ownerId, "add_subscription", f.externalId, who.token.id, choice.id);
    return resultText("confirmed", choice.id);
  }
  const row = ownedFields(who.ownerId, {
    plaid_stream_id: `assistant:${who.ownerId}:${f.externalId}`,
    merchant_name: f.merchant,
    frequency: f.frequency,
    average_amount: f.amount,
    last_amount: f.amount,
    next_date: f.nextDate,
    is_income: false,
    active: true,
    status: "MATURE",
    category_id: cat?.id ?? null,
    assistant_name: who.token.name,
    external_id: f.externalId,
    token_id: who.token.id,
  });
  if (row.user_id !== who.ownerId) throw new WriteRejected("Couldn't save that.");
  const ins = await db.from("recurring").insert(row).select("id, user_id").single();
  if (ins.error?.code === "23505") {
    const id = await existingId("recurring", who.ownerId, f.externalId);
    if (!id) fail(ins.error);
    await remember(who.ownerId, "add_subscription", f.externalId, who.token.id, id);
    return resultText("exists", id);
  }
  if (ins.error || !ins.data || ins.data.user_id !== who.ownerId) fail(ins.error);
  await remember(who.ownerId, "add_subscription", f.externalId, who.token.id, ins.data.id as string);
  return resultText("created", ins.data.id as string);
}
