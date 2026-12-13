import "server-only";
import { createAdminClient } from "@/utils/supabase/admin";
import { MAX_TOKENS, hashToken, safeToolName, scopesOf, type TokenRow } from "@/lib/mcp/token";

const MISSING = /personal_access_tokens|mcp_access_log|schema cache/i;

function unavailable(error: { message?: string; code?: string } | null, fallback: string): string | null {
  if (!error) return null;
  if (error.code === "42P01" || error.code === "42703" || error.code === "PGRST204" || error.code === "PGRST205" || MISSING.test(error.message ?? ""))
    return "Tokens aren't available yet. Restart broke so the database update can run.";
  console.error("[broke] mcp tokens:", error.message);
  return fallback;
}

export async function findToken(secret: string): Promise<{ row: TokenRow | null; error: string | null }> {
  const { data, error } = await createAdminClient()
    .from("personal_access_tokens")
    .select("id, user_id, revoked_at, scopes, name")
    .eq("token_hash", hashToken(secret))
    .maybeSingle();
  if (error) return { row: null, error: unavailable(error, "Couldn't check the token.") ?? "Couldn't check the token." };
  if (!data) return { row: null, error: null };
  return {
    row: {
      id: data.id as string,
      userId: data.user_id as string,
      revokedAt: (data.revoked_at as string | null) ?? null,
      scopes: scopesOf(data.scopes),
      name: typeof data.name === "string" ? data.name : "",
    },
    error: null,
  };
}

export type TokenPublic = { id: string; name: string; prefix: string; created_at: string; last_used_at: string | null; can_write: boolean };

export async function listTokens(userId: string): Promise<{ tokens: TokenPublic[]; error: string | null }> {
  const { data, error } = await createAdminClient()
    .from("personal_access_tokens")
    .select("id, name, token_prefix, created_at, last_used_at, scopes")
    .eq("user_id", userId)
    .is("revoked_at", null)
    .order("created_at", { ascending: false });
  if (error) return { tokens: [], error: unavailable(error, "Couldn't load tokens.") };
  return {
    tokens: (data ?? []).map((r) => ({
      id: r.id as string,
      name: r.name as string,
      prefix: r.token_prefix as string,
      created_at: r.created_at as string,
      last_used_at: (r.last_used_at as string | null) ?? null,
      can_write: scopesOf(r.scopes).includes("write"),
    })),
    error: null,
  };
}

export async function createToken(userId: string, name: string, hash: string, prefix: string, scopes: string[]): Promise<{ row: TokenPublic; error: null } | { row: null; error: string }> {
  const db = createAdminClient();
  const { count, error: countError } = await db
    .from("personal_access_tokens")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .is("revoked_at", null);
  if (countError) return { row: null, error: unavailable(countError, "Couldn't save that. Try again.") ?? "Couldn't save that. Try again." };
  if ((count ?? 0) >= MAX_TOKENS) return { row: null, error: "You can have up to 10 tokens. Revoke one first." };
  const { data, error } = await db
    .from("personal_access_tokens")
    .insert({ user_id: userId, name, token_hash: hash, token_prefix: prefix, scopes: scopesOf(scopes) })
    .select("id, name, token_prefix, created_at, last_used_at, scopes")
    .single();
  if (error || !data) return { row: null, error: unavailable(error, "Couldn't save that. Try again.") ?? "Couldn't save that. Try again." };
  return {
    row: {
      id: data.id as string,
      name: data.name as string,
      prefix: data.token_prefix as string,
      created_at: data.created_at as string,
      last_used_at: null,
      can_write: scopesOf(data.scopes).includes("write"),
    },
    error: null,
  };
}

/** Revoke only this user's token. Returns false when it isn't theirs or is already revoked. */
export async function revokeToken(userId: string, id: string): Promise<{ ok: boolean; error: string | null }> {
  const { data, error } = await createAdminClient()
    .from("personal_access_tokens")
    .update({ revoked_at: new Date().toISOString() })
    .eq("id", id)
    .eq("user_id", userId)
    .is("revoked_at", null)
    .select("id")
    .maybeSingle();
  if (error) return { ok: false, error: unavailable(error, "Couldn't revoke that. Try again.") };
  return { ok: !!data, error: null };
}

/** Best-effort last-used time and access log. Failures are logged and not shown to the caller. */
export async function noteUse(tokenId: string, tool: string) {
  try {
    const db = createAdminClient();
    const name = safeToolName(tool);
    const [, log] = await Promise.all([
      db.from("personal_access_tokens").update({ last_used_at: new Date().toISOString() }).eq("id", tokenId).is("revoked_at", null),
      db.from("mcp_access_log").insert({ token_id: tokenId, tool: name }),
    ]);
    if (log.error) console.error("[broke] mcp log:", log.error.message);
    await db.from("mcp_access_log").delete().eq("token_id", tokenId).lt("created_at", new Date(Date.now() - 30 * 864e5).toISOString());
  } catch (e) {
    console.error("[broke] mcp log:", e instanceof Error ? e.message : e);
  }
}
