import { fileMatches } from "@/lib/mcp/writes";
import { isUuid } from "@/lib/mcp/token";
import { createAdminClient } from "@/utils/supabase/admin";
import { createClient } from "@/utils/supabase/server";

export const dynamic = "force-dynamic";

const NAMES = { "application/pdf": "receipt.pdf", "image/jpeg": "receipt.jpg", "image/png": "receipt.png", "image/webp": "receipt.webp" } as const;

function toBytes(v: unknown): Uint8Array | null {
  if (v instanceof Uint8Array) return v;
  if (typeof v !== "string" || !v) return null;
  if (v.startsWith("\\x")) return Buffer.from(v.slice(2), "hex");
  return Buffer.from(v, "base64");
}

// The signed-in owner's file only. The type is checked again from the bytes, not from the stored label alone.
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const headers = { "cache-control": "private, no-store", "x-content-type-options": "nosniff" };
  if (!isUuid(id)) return new Response("Not found", { status: 404, headers });
  const { data: { user } } = await (await createClient()).auth.getUser();
  if (!user) return new Response("Not signed in", { status: 401, headers });
  const { data, error } = await createAdminClient().from("receipts").select("media_type, file_bytes").eq("id", id).eq("user_id", user.id).maybeSingle();
  if (error || !data) return new Response("Not found", { status: 404, headers });
  const bytes = toBytes(data.file_bytes);
  const media = data.media_type as string;
  if (!bytes || !fileMatches(media, bytes)) return new Response("Not found", { status: 404, headers });
  const name = NAMES[media];
  return new Response(Buffer.from(bytes), {
    headers: { ...headers, "content-type": media, "content-disposition": `inline; filename="${name}"` },
  });
}
