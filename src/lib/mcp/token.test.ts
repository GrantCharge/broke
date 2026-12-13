// Run: node src/lib/mcp/token.test.ts
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  MCP_LEVEL,
  accessEvent,
  bearerSecret,
  callScope,
  canWrite,
  cleanName,
  clientIp,
  createLimiter,
  createPersonalToken,
  decideAuth,
  hashToken,
  scopesFromChoice,
  scopesOf,
  toolNameOf,
} from "./token.ts";

assert.equal(MCP_LEVEL, "summary");

const made = createPersonalToken();
assert.match(made.secret, /^broke_[A-Za-z0-9_-]{43}$/);
assert.equal(made.hash, createHash("sha256").update(made.secret).digest("hex"));
assert.equal(made.hash.includes(made.secret), false);
assert.equal(hashToken(made.secret), made.hash);
assert.ok(made.secret.startsWith(made.prefix));
assert.notEqual(made.prefix, made.secret);
assert.notEqual(createPersonalToken().hash, made.hash);

assert.equal(bearerSecret(`Bearer ${made.secret}`), made.secret);
assert.equal(bearerSecret(`bearer ${made.secret}`), made.secret);
assert.equal(bearerSecret(made.secret), null);
assert.equal(bearerSecret("Bearer nope"), null);
assert.equal(bearerSecret(null), null);

assert.equal(cleanName("  Grok  "), "Grok");
assert.equal(cleanName(""), null);
assert.equal(cleanName("x".repeat(61)), null);
assert.equal(cleanName(1), null);

const row = { id: "tok-a", userId: "user-a", revokedAt: null as string | null };
const ok = decideAuth({ secret: made.secret, row, tokenAllowed: true, ipAllowed: true });
assert.equal(ok.ok, true);
if (ok.ok) {
  assert.equal(ok.userId, "user-a");
  assert.equal(ok.tokenId, "tok-a");
}

// Revoked, missing, and unknown are all 401. A user id in the arguments cannot change the owner.
assert.deepEqual(decideAuth({ secret: made.secret, row: { ...row, revokedAt: "2026-01-01T00:00:00.000Z" }, tokenAllowed: true, ipAllowed: true }), { ok: false, status: 401 });
assert.deepEqual(decideAuth({ secret: null, row: null, tokenAllowed: true, ipAllowed: true }), { ok: false, status: 401 });
assert.deepEqual(decideAuth({ secret: made.secret, row: null, tokenAllowed: true, ipAllowed: true }), { ok: false, status: 401 });
assert.deepEqual(decideAuth({ secret: made.secret, row, tokenAllowed: false, ipAllowed: true }), { ok: false, status: 429 });
assert.deepEqual(decideAuth({ secret: null, row: null, tokenAllowed: true, ipAllowed: false }), { ok: false, status: 429 });

const writeTok = decideAuth({ secret: made.secret, row: { ...row, scopes: ["write"], name: "Grok" }, tokenAllowed: true, ipAllowed: true });
assert.equal(writeTok.ok, true);
if (writeTok.ok) {
  assert.deepEqual(writeTok.scopes, ["write"]);
  assert.equal(writeTok.name, "Grok");
  assert.equal(canWrite(writeTok.scopes), true);
}
const readTok = decideAuth({ secret: made.secret, row, tokenAllowed: true, ipAllowed: true });
assert.equal(readTok.ok, true);
if (readTok.ok) {
  assert.deepEqual(readTok.scopes, []);
  assert.equal(canWrite(readTok.scopes), false);
}
// A mixed or unexpected scope list does not grant write.
assert.deepEqual(scopesOf(["write", "admin"]), []);
assert.deepEqual(scopesOf("write"), []);
assert.deepEqual(scopesFromChoice(true), ["write"]);
assert.deepEqual(scopesFromChoice("true"), []);
assert.deepEqual(scopesFromChoice(["write"]), []);
assert.deepEqual(scopesFromChoice(undefined), []);
const dirty = decideAuth({ secret: made.secret, row: { ...row, scopes: ["write", "admin"] }, tokenAllowed: true, ipAllowed: true });
assert.equal(dirty.ok, true);
if (dirty.ok) assert.deepEqual(dirty.scopes, []);

const other = decideAuth({ secret: made.secret, row: { id: "tok-b", userId: "user-b", revokedAt: null }, tokenAllowed: true, ipAllowed: true });
assert.equal(other.ok, true);
if (other.ok) {
  const scoped = callScope(other.userId, { user_id: "user-a", userId: "user-a", from: "2024-01" });
  assert.equal(scoped.userId, "user-b");
  assert.equal("user_id" in scoped.input, false);
  assert.equal("userId" in scoped.input, false);
  assert.equal(scoped.input.from, "2024-01");
}

const named = toolNameOf({ method: "tools/call", params: { name: "spending_summary", arguments: { user_id: "user-b", query: "secret merchant" } } });
assert.equal(named, "spending_summary");
assert.equal(named.includes("secret"), false);
assert.equal(named.includes("user-b"), false);
assert.equal(toolNameOf({ method: "tools/call", params: { name: "DROP TABLE", arguments: { note: "secret" } } }), "tools/call");
assert.equal(toolNameOf([{ method: "tools/list" }, { method: "tools/call", params: { name: "list_accounts", arguments: { x: 1 } } }]), "tools/list,list_accounts");

const event = accessEvent("tok-a", "spending_summary", "2026-01-01T00:00:00.000Z");
assert.deepEqual(Object.keys(event).sort(), ["created_at", "token_id", "tool"]);
assert.equal(event.tool, "spending_summary");
assert.equal(JSON.stringify(event).includes("merchant"), false);

const headers = new Headers({ "x-forwarded-for": "203.0.113.1, 10.0.0.4" });
assert.equal(clientIp(headers), "10.0.0.4");

const lim = createLimiter(2, 1000);
assert.equal(lim.allow("a", 0), true);
assert.equal(lim.allow("a", 10), true);
assert.equal(lim.allow("a", 20), false);
assert.equal(lim.allow("b", 20), true);
assert.equal(lim.allow("a", 2000), true);

console.log("token.test.ts ok");
