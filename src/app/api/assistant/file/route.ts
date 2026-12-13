import { previewOrSave } from "@/lib/chat-file-store";
import { userTz } from "@/lib/data";
import { fmtFor, todayIn } from "@/lib/format";
import { briefError } from "@/lib/pictures";
import { createClient } from "@/utils/supabase/server";

// The model's file block, checked and then saved only when the person presses Add.
export async function POST(request: Request) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) return new Response("Not signed in", { status: 401 });
  let body: { proposal?: unknown; save?: unknown; image?: unknown };
  try {
    body = await request.json();
  } catch {
    return Response.json({ line: "Couldn't read that.", canSave: false, saved: false }, { status: 400 });
  }
  const profile = user.user_metadata?.profile as { country?: string; currency?: string } | undefined;
  const home = fmtFor(profile).currency.toUpperCase();
  try {
    const answer = await previewOrSave({
      userId: user.id,
      proposal: body.proposal,
      today: todayIn(await userTz()),
      home,
      save: body.save === true,
      image: body.save === true ? body.image : undefined,
    });
    return Response.json(answer);
  } catch (e) {
    console.error("[broke] file:", briefError(e));
    return Response.json({ line: "Couldn't save that. Try again in a moment.", canSave: false, saved: false });
  }
}
