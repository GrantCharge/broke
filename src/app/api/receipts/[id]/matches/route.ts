import { listMatches } from "@/lib/receipt-review";
import { isUuid } from "@/lib/mcp/token";
import { briefError } from "@/lib/pictures";
import { createClient } from "@/utils/supabase/server";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!isUuid(id)) return Response.json({ matches: [], createLine: "That receipt isn't in your accounts.", closed: true, receipt: null }, { status: 404 });
  const { data: { user } } = await (await createClient()).auth.getUser();
  if (!user) return new Response("Not signed in", { status: 401 });
  try {
    return Response.json(await listMatches(user.id, id));
  } catch (e) {
    console.error("[broke] receipt matches:", briefError(e));
    return Response.json({ matches: [], createLine: "Couldn't look for a matching charge.", closed: false, receipt: null }, { status: 500 });
  }
}
