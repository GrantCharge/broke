// Run: node src/lib/llm/local-request.test.ts
import assert from "node:assert/strict";
import { isLocalRequest } from "./local-request.ts";

const req = (url: string, headers: Record<string, string>) => new Request(url, { headers });

// The deployed 403: request.url is the public origin (or Next's placeholder), Host is loopback.
assert.equal(isLocalRequest(req("https://broke.example/api/agent/tools", { host: "127.0.0.1:3000" })), true);
assert.equal(isLocalRequest(req("http://n/api/agent/tools", { host: "127.0.0.1:3000" })), true);
assert.equal(isLocalRequest(req("http://0.0.0.0:3000/api/agent/tools", { host: "localhost:3000" })), true);
assert.equal(isLocalRequest(req("http://[::1]:3000/api/agent/tools", { host: "[::1]:3000" })), true);

// Next fills x-forwarded-for with the socket address on a real loopback call.
assert.equal(
  isLocalRequest(req("http://n/api/agent/tools", { host: "127.0.0.1:3000", "x-forwarded-for": "::ffff:127.0.0.1" })),
  true,
);

// Public site, and a spoofed Host from a public client. Both would 403 the local tools route.
assert.equal(isLocalRequest(req("https://broke.example/api/agent/tools", { host: "broke.example" })), false);
assert.equal(
  isLocalRequest(req("https://broke.example/api/agent/tools", { host: "127.0.0.1", "x-forwarded-for": "203.0.113.8" })),
  false,
);
assert.equal(
  isLocalRequest(req("http://127.0.0.1/api/agent/tools", { host: "127.0.0.1", "x-forwarded-for": "203.0.113.8, 127.0.0.1" })),
  false,
);
assert.equal(isLocalRequest(req("https://broke.example/api/agent/tools", {})), false);

console.log("local-request.test.ts ok");
