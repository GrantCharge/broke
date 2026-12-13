import { createHash, randomBytes } from "node:crypto";

// Personal access tokens for the remote MCP endpoint. The plaintext is shown once and never stored.
// Remote callers are outside assistants. Reads are the summary tools only (rounded amounts, placeholder names).
// A token can add data only when its scopes include "write", chosen in Settings. Empty scopes stay read-only.
export const MCP_LEVEL = "summary" as const;
export const TOKEN_PREFIX = "broke_";
const SECRET_BYTES = 32;
const PREFIX_EXTRA = 8;
const TOKEN_RE = /^broke_[A-Za-z0-9_-]{43}$/;

export type TokenRow = { id: string; userId: string; revokedAt: string | null; scopes?: unknown; name?: string };
export type AuthOk = { ok: true; tokenId: string; userId: string; scopes: string[]; name: string };
export type AuthFail = { ok: false; status: 401 | 429 };
export type AuthResult = AuthOk | AuthFail;

/** Only an array of "write" grants a write. Anything else, including a mix, stays read-only. */
export function scopesOf(v: unknown): string[] {
  if (!Array.isArray(v) || !v.length || !v.every((s) => s === "write")) return [];
  return ["write"];
}

/** True only when the person ticked Can add data. A string, a list, or anything else stays read-only. */
export function scopesFromChoice(canAdd: unknown): string[] {
  return canAdd === true ? ["write"] : [];
}

export function canWrite(scopes: readonly string[] | null | undefined): boolean {
  return scopesOf(scopes).includes("write");
}

export function createPersonalToken() {
  const secret = `${TOKEN_PREFIX}${randomBytes(SECRET_BYTES).toString("base64url")}`;
  return { secret, hash: hashToken(secret), prefix: secret.slice(0, TOKEN_PREFIX.length + PREFIX_EXTRA) };
}

export function hashToken(secret: string) {
  return createHash("sha256").update(secret).digest("hex");
}

/** The bearer secret, or null when the header is missing, not Bearer, or not a broke token. */
export function bearerSecret(header: string | null): string | null {
  if (!header) return null;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header.trim());
  if (!m || !TOKEN_RE.test(m[1])) return null;
  return m[1];
}

export function cleanName(name: unknown): string | null {
  if (typeof name !== "string") return null;
  const s = name.trim().replace(/[\u0000-\u001f]/g, "");
  if (s.length < 1 || s.length > 60) return null;
  return s;
}

export function isUuid(id: unknown): id is string {
  return typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

/**
 * Who a tool call runs as. Always the token owner. A user id inside the arguments is dropped
 * so it cannot steer a query at someone else.
 */
export function callScope(ownerId: string, args: unknown): { userId: string; input: Record<string, unknown> } {
  const input = args && typeof args === "object" && !Array.isArray(args) ? { ...(args as Record<string, unknown>) } : {};
  delete input.user_id;
  delete input.userId;
  return { userId: ownerId, input };
}

const TOOL_NAME = /^[a-z_][a-z0-9_]{0,63}$/;
const METHOD_NAME = /^[a-z][a-z0-9/_-]{0,63}$/;

/** A log label for one JSON-RPC body. Tool arguments are never included. */
export function toolNameOf(body: unknown): string {
  const one = (msg: unknown): string => {
    if (!msg || typeof msg !== "object") return "unknown";
    const method = (msg as { method?: unknown }).method;
    if (method === "tools/call") {
      const name = (msg as { params?: { name?: unknown } }).params?.name;
      return typeof name === "string" && TOOL_NAME.test(name) ? name : "tools/call";
    }
    if (typeof method === "string" && METHOD_NAME.test(method)) return method;
    return "unknown";
  };
  const joined = Array.isArray(body) ? body.map(one).join(",") : one(body);
  return joined.slice(0, 80) || "unknown";
}

export function safeToolName(name: string) {
  return METHOD_NAME.test(name) || TOOL_NAME.test(name) ? name.slice(0, 80) : "unknown";
}

/** A log row. No request body, no amounts, no names. */
export function accessEvent(tokenId: string, tool: string, at: string) {
  return { token_id: tokenId, tool: safeToolName(tool), created_at: at };
}

export function decideAuth(o: { secret: string | null; row: TokenRow | null; tokenAllowed: boolean; ipAllowed: boolean }): AuthResult {
  const live = o.secret && o.row && !o.row.revokedAt ? o.row : null;
  if (!live) return { ok: false, status: o.ipAllowed ? 401 : 429 };
  if (!o.tokenAllowed) return { ok: false, status: 429 };
  return { ok: true, tokenId: live.id, userId: live.userId, scopes: scopesOf(live.scopes), name: typeof live.name === "string" ? live.name.slice(0, 60) : "" };
}

/** The client address a reverse proxy appended, else the only address, else "unknown". */
export function clientIp(headers: { get(name: string): string | null }): string {
  const fwd = headers.get("x-forwarded-for");
  if (fwd) {
    const parts = fwd.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1]!;
  }
  const real = headers.get("x-real-ip")?.trim();
  return real || "unknown";
}

export function createLimiter(limit: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return {
    allow(key: string, now: number) {
      if (hits.size > 5000) {
        for (const [k, v] of hits) if (v.every((t) => now - t >= windowMs)) hits.delete(k);
      }
      const prev = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
      if (prev.length >= limit) {
        hits.set(key, prev);
        return false;
      }
      prev.push(now);
      hits.set(key, prev);
      return true;
    },
  };
}

export const CALLS_PER_MINUTE = 60;
export const FAILURES_PER_MINUTE = 30;
export const LIMIT_WINDOW_MS = 60_000;
export const MAX_TOKENS = 10;
