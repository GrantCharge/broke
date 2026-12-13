import { createToken, listTokens, revokeToken } from "@/lib/mcp/store";
import { cleanName, createPersonalToken, isUuid, scopesFromChoice } from "@/lib/mcp/token";
import { createClient } from "@/utils/supabase/server";

export const dynamic = "force-dynamic";

const noStore = { "cache-control": "no-store" };

async function userId() {
  const { data: { user } } = await (await createClient()).auth.getUser();
  return user?.id ?? null;
}

export async function GET() {
  const id = await userId();
  if (!id) return new Response("Not signed in", { status: 401, headers: noStore });
  const { tokens, error } = await listTokens(id);
  if (error) return new Response(error, { status: 500, headers: noStore });
  return Response.json({ tokens }, { headers: noStore });
}

export async function POST(request: Request) {
  const id = await userId();
  if (!id) return new Response("Not signed in", { status: 401, headers: noStore });
  const body = (await request.json().catch(() => null)) as { name?: unknown; can_add?: unknown } | null;
  const name = cleanName(body?.name);
  if (!name) return new Response("Name the token first.", { status: 400, headers: noStore });
  const made = createPersonalToken();
  // Only a real boolean true grants write. A missing field, a string, or a list stays read-only.
  const { row, error } = await createToken(id, name, made.hash, made.prefix, scopesFromChoice(body?.can_add));
  if (error || !row) return new Response(error ?? "Couldn't save that. Try again.", { status: error?.includes("10 tokens") ? 400 : 500, headers: noStore });
  return Response.json({ token: made.secret, ...row }, { headers: noStore });
}

export async function DELETE(request: Request) {
  const id = await userId();
  if (!id) return new Response("Not signed in", { status: 401, headers: noStore });
  const body = (await request.json().catch(() => null)) as { id?: unknown } | null;
  if (!isUuid(body?.id)) return new Response("No such token.", { status: 404, headers: noStore });
  const { ok, error } = await revokeToken(id, body.id);
  if (error) return new Response(error, { status: 500, headers: noStore });
  if (!ok) return new Response("No such token.", { status: 404, headers: noStore });
  return new Response(null, { status: 204, headers: noStore });
}
