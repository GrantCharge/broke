// "Export all my data": one zip of CSV files with the signed-in person's own rows.
// The secret key reads them, so every query below must filter by user.id.
import { EXPORT_TABLES, receiptFile, toCsv, zip } from "@/lib/backup/export";
import { createAdminClient } from "@/utils/supabase/admin";
import { getUser } from "@/lib/data";

export const runtime = "nodejs";
export const maxDuration = 60;

const PAGE = 1000;
type Row = Record<string, unknown>;
type Page = PromiseLike<{ data: unknown; error: { message: string } | null }>;

async function all(page: (from: number, to: number) => Page): Promise<Row[]> {
  const rows: Row[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const got = (data ?? []) as Row[];
    rows.push(...got);
    if (got.length < PAGE) return rows;
  }
}

export async function GET() {
  const { user } = await getUser();
  if (!user) return Response.json({ error: "Sign in first." }, { status: 401 });
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) return Response.json({ error: "Export needs SUPABASE_SERVICE_ROLE_KEY on the server." }, { status: 503 });
  const db = createAdminClient();
  try {
    const files: { name: string; data: Buffer }[] = [];
    const add = (name: string, text: string) => files.push({ name, data: Buffer.from(text) });
    const [tables, categories, shares, receipts] = await Promise.all([
      Promise.all(EXPORT_TABLES.map((t) => all((a, b) => db.from(t.table).select(t.columns).eq("user_id", user.id).order(t.order ?? "id").range(a, b)))),
      // Your own categories and the built-in ones your transactions point at.
      all((a, b) => db.from("categories").select("*").or(`user_id.eq.${user.id},user_id.is.null`).order("id").range(a, b)),
      // Sharing, without the invite secret.
      all((a, b) =>
        db.from("shares").select("id, owner_id, owner_email, partner_email, partner_id, expires_at, accepted_at, created_at")
          .or(`owner_id.eq.${user.id},partner_id.eq.${user.id}`).order("id").range(a, b)),
      all((a, b) =>
        db.from("receipts").select("id, user_id, transaction_id, external_id, merchant, amount, currency, date, note, category_id, file_name, assistant_name, created_at")
          .eq("user_id", user.id).order("id").range(a, b)),
    ]);
    add("profile.json", JSON.stringify({ email: user.email, profile: user.user_metadata?.profile ?? {}, exportedAt: new Date().toISOString() }, null, 2));
    EXPORT_TABLES.forEach((t, i) => add(`${t.table}.csv`, toCsv(tables[i])));
    add("categories.csv", toCsv(categories));
    add("shares.csv", toCsv(shares));
    add("receipts.csv", toCsv(receipts));
    // Files a few at a time: each can be 1.5 MB.
    for (let i = 0; i < receipts.length; i += 20) {
      const ids = receipts.slice(i, i + 20).map((r) => r.id as string);
      const { data, error } = await db.from("receipts").select("id, media_type, file_bytes").eq("user_id", user.id).in("id", ids);
      if (error) throw new Error(error.message);
      for (const row of data ?? []) {
        const file = receiptFile(row);
        if (file) files.push(file);
      }
    }

    const name = `broke-export-${new Date().toISOString().slice(0, 10)}.zip`;
    return new Response(new Uint8Array(zip(files)), {
      headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" },
    });
  } catch (e) {
    console.error("[broke] export:", e instanceof Error ? e.message : e);
    return Response.json({ error: "The export failed. Try again." }, { status: 500 });
  }
}
