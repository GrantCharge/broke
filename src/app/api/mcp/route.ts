import { z } from "zod";
import { Server } from "@modelcontextprotocol/sdk/server";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { openUserClient } from "@/lib/llm/agent-auth";
import { aiAllowed } from "@/lib/llm/gate";
import { makeTools } from "@/lib/llm/shared";
import { fmtFor } from "@/lib/format";
import { findToken, noteUse } from "@/lib/mcp/store";
import { addReceipt, addSubscription, addTransaction } from "@/lib/mcp/write-store";
import { WRITE_TOOL_DOCS, callAllowed, isWriteTool, rejectText, safeIssue } from "@/lib/mcp/writes";
import { createAdminClient } from "@/utils/supabase/admin";
import {
  CALLS_PER_MINUTE,
  FAILURES_PER_MINUTE,
  LIMIT_WINDOW_MS,
  MCP_LEVEL,
  bearerSecret,
  callScope,
  clientIp,
  createLimiter,
  canWrite,
  decideAuth,
  toolNameOf,
} from "@/lib/mcp/token";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// One process, one counter. A restart clears it. Enough for a single self-hosted container.
const limits = ((globalThis as unknown as { __brokeMcpLimit?: { fail: ReturnType<typeof createLimiter>; ok: ReturnType<typeof createLimiter> } }).__brokeMcpLimit ??= {
  fail: createLimiter(FAILURES_PER_MINUTE, LIMIT_WINDOW_MS),
  ok: createLimiter(CALLS_PER_MINUTE, LIMIT_WINDOW_MS),
});

const noStore = { "cache-control": "no-store" };

function text(status: number, message: string, extra?: Record<string, string>) {
  return new Response(message, { status, headers: { ...noStore, ...extra } });
}

function inputSchema(schema: z.ZodType) {
  const json = z.toJSONSchema(schema) as { type?: string; properties?: Record<string, object>; required?: string[]; $schema?: string };
  delete json.$schema;
  if (json.type !== "object") return { type: "object" as const, properties: {} };
  return json as { type: "object"; properties?: Record<string, object>; required?: string[] };
}

async function authenticate(request: Request) {
  const secret = bearerSecret(request.headers.get("authorization"));
  if (!secret) {
    const decision = decideAuth({ secret, row: null, tokenAllowed: true, ipAllowed: limits.fail.allow(clientIp(request.headers), Date.now()) });
    return { decision, error: null as string | null };
  }
  const found = await findToken(secret).catch((e: unknown) => {
    console.error("[broke] mcp tokens:", e instanceof Error ? e.message : e);
    return { row: null, error: "Couldn't check the token." };
  });
  if (found.error) return { decision: null, error: found.error };
  const now = Date.now();
  const live = found.row && !found.row.revokedAt ? found.row : null;
  const decision = live
    ? decideAuth({ secret, row: found.row, tokenAllowed: limits.ok.allow(live.id, now), ipAllowed: true })
    : decideAuth({ secret, row: found.row, tokenAllowed: true, ipAllowed: limits.fail.allow(clientIp(request.headers), now) });
  return { decision, error: null as string | null };
}

function denied(status: 401 | 429) {
  if (status === 429) return text(429, "Too many requests", { "retry-after": "60" });
  return text(401, "Unauthorized", { "www-authenticate": 'Bearer realm="broke"' });
}

async function toolOf(request: Request) {
  try {
    return toolNameOf(await request.clone().json());
  } catch {
    return "unknown";
  }
}

async function serve(request: Request, userId: string, tokenId: string, scopes: string[], tokenName: string) {
  const { data: owner, error: ownerError } = await createAdminClient().auth.admin.getUserById(userId);
  if (ownerError || !owner.user) return text(500, "Couldn't open your data.");
  if (!aiAllowed(owner.user)) return text(403, "AI is off. Turn it on in Settings.");
  const opened = await openUserClient(userId);
  if (!opened || opened.user.id !== userId) return text(500, "Couldn't open your data.");
  await noteUse(tokenId, await toolOf(request));

  const profile = opened.user.user_metadata?.profile as Record<string, unknown> | undefined;
  const country = typeof profile?.country === "string" ? profile.country : undefined;
  const currency = typeof profile?.currency === "string" ? profile.currency : undefined;
  const home = fmtFor({ country, currency }).currency.toUpperCase();
  const today = new Date().toISOString().slice(0, 10);
  const who = { ownerId: userId, scopes, token: { id: tokenId, name: tokenName || "Outside assistant" } };
  const reads = makeTools(opened.supabase, profile, opened.user.id, MCP_LEVEL);
  // A read token is not given the add tools at all. The call check below is the same rule again.
  const writes = canWrite(scopes) ? WRITE_TOOL_DOCS.map((t) => ({
    name: t.name,
    description: t.description,
    schema: t.schema,
    run: (input: Record<string, unknown>) => t.name === "add_transaction" ? addTransaction(who, input, today)
      : t.name === "add_receipt" ? addReceipt(who, input, today)
      : addSubscription(who, input, today, home),
  })) : [];
  const tools = [...reads, ...writes];
  const server = new Server({ name: "broke", version: "1.0.0" }, { capabilities: { tools: {} } });
  const marks = (name: string) => isWriteTool(name)
    ? { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
    : { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map((t) => ({ name: t.name, description: t.description, inputSchema: inputSchema(t.schema), annotations: marks(t.name) })),
  }));
  server.setRequestHandler(CallToolRequestSchema, async (req) => {
    const name = req.params.name;
    if (!callAllowed(scopes, name)) return { content: [{ type: "text" as const, text: `Unknown tool ${name}` }], isError: true };
    const t = tools.find((x) => x.name === name);
    if (!t) return { content: [{ type: "text" as const, text: `Unknown tool ${name}` }], isError: true };
    const scoped = callScope(opened.user.id, req.params.arguments);
    if (scoped.userId !== userId) return { content: [{ type: "text" as const, text: "That lookup failed." }], isError: true };
    const parsed = t.schema.safeParse(scoped.input);
    if (!parsed.success) return { content: [{ type: "text" as const, text: isWriteTool(name) ? safeIssue(parsed.error) : "Invalid arguments" }], isError: true };
    try {
      const textOut = await t.run(parsed.data as Record<string, unknown>);
      return { content: [{ type: "text" as const, text: textOut }] };
    } catch (e) {
      const rejected = rejectText(e);
      if (rejected) return { content: [{ type: "text" as const, text: rejected }], isError: true };
      console.error("[broke] mcp:", name, e instanceof Error ? e.message : e);
      return { content: [{ type: "text" as const, text: isWriteTool(name) ? "Couldn't save that." : "That lookup failed." }], isError: true };
    }
  });

  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    const res = await transport.handleRequest(request);
    const body = await res.text();
    const headers = new Headers(res.headers);
    headers.set("cache-control", "no-store");
    return new Response(body, { status: res.status, statusText: res.statusText, headers });
  } finally {
    await Promise.allSettled([transport.close(), server.close()]);
  }
}

async function entry(request: Request) {
  const { decision, error } = await authenticate(request);
  if (error) return text(500, error);
  if (!decision?.ok) return denied(decision?.status ?? 401);
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null }), {
      status: 405,
      headers: { ...noStore, "content-type": "application/json", allow: "POST" },
    });
  }
  return serve(request, decision.userId, decision.tokenId, decision.scopes, decision.name);
}

export const GET = entry;
export const POST = entry;
export const DELETE = entry;
