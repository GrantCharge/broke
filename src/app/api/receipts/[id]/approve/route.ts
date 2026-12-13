import { isUuid } from "@/lib/mcp/token";
import { approveReceipt } from "@/lib/receipt-review";
import { briefError } from "@/lib/pictures";
import { createClient } from "@/utils/supabase/server";

export const dynamic = "force-dynamic";

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!isUuid(id)) return Response.json({ ok: false, line: "That receipt isn't in your accounts." }, { status: 404 });
  const { data: { user } } = await (await createClient()).auth.getUser();
  if (!user) return new Response("Not signed in", { status: 401 });
  let body: { transactionId?: unknown; create?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ ok: false, line: "Pick a charge, or add it as spending." }, { status: 400 });
  }
  if (body.transactionId != null && (typeof body.transactionId !== "string" || !isUuid(body.transactionId))) {
    return Response.json({ ok: false, line: "That charge isn't in your accounts." }, { status: 400 });
  }
  try {
    const out = await approveReceipt(user.id, id, body);
    return Response.json(out, { status: out.ok ? 200 : 400 });
  } catch (e) {
    console.error("[broke] receipt approve:", briefError(e));
    return Response.json({ ok: false, line: "Couldn't approve that. Try again in a moment." }, { status: 500 });
  }
}
