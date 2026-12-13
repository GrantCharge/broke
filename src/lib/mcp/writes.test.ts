// Run: node src/lib/mcp/writes.test.ts
import assert from "node:assert/strict";
import {
  addTransactionSchema,
  accountOwned,
  callAllowed,
  checkSubscription,
  checkTransaction,
  confirmChoice,
  decodeReceiptFile,
  matchReceipt,
  merchantsMatch,
  ownedFields,
  pickCategory,
  resultText,
  visibleToolNames,
  writePlan,
  type Cat,
} from "./writes.ts";

const READ: string[] = [];
const WRITE = ["write"];
const NAMES = ["list_accounts", "spending_summary", "add_transaction", "add_receipt", "add_subscription"];
const TODAY = "2026-12-13";

assert.deepEqual(visibleToolNames(NAMES, READ), ["list_accounts", "spending_summary"]);
assert.deepEqual(visibleToolNames(NAMES, WRITE), NAMES);
assert.equal(callAllowed(READ, "add_transaction"), false);
assert.equal(callAllowed(READ, "add_receipt"), false);
assert.equal(callAllowed(READ, "add_subscription"), false);
assert.equal(callAllowed(WRITE, "add_transaction"), true);
assert.equal(callAllowed(READ, "list_accounts"), true);
assert.equal(callAllowed(READ, "spending_summary"), true);
assert.equal(callAllowed(["write", "admin"], "add_transaction"), false);

const owner = "user-a";
const live = { userId: owner, removed: false, targetLive: true, targetId: "row-1" };
assert.equal(writePlan({ ownerId: owner, scopes: WRITE, tool: "add_transaction", prior: null }), "insert");
assert.equal(writePlan({ ownerId: owner, scopes: WRITE, tool: "add_receipt", prior: live }), "exists");
assert.equal(writePlan({ ownerId: owner, scopes: WRITE, tool: "add_subscription", prior: { ...live, removed: true } }), "removed");
assert.equal(writePlan({ ownerId: owner, scopes: WRITE, tool: "add_transaction", prior: { ...live, targetLive: false } }), "removed");
assert.equal(writePlan({ ownerId: owner, scopes: WRITE, tool: "add_transaction", prior: { ...live, userId: "user-b" } }), "deny");
assert.equal(writePlan({ ownerId: owner, scopes: READ, tool: "add_transaction", prior: null }), "deny");
assert.equal(writePlan({ ownerId: owner, scopes: WRITE, tool: "list_accounts", prior: null }), "deny");

const fields = ownedFields(owner, { user_id: "user-b", userId: "user-b", merchant: "Apple" });
assert.equal(fields.user_id, owner);
assert.equal("userId" in fields, false);
assert.equal(fields.merchant, "Apple");

assert.equal(accountOwned(owner, { userId: owner, manual: true }), true);
assert.equal(accountOwned(owner, { userId: "user-b", manual: true }), false);
assert.equal(accountOwned(owner, { userId: owner, manual: false }), false);
assert.equal(accountOwned(owner, null), false);

const cats: Cat[] = [
  { id: "built", userId: null, key: "FOOD_AND_DRINK", label: "Food and drink", kind: "spend" },
  { id: "mine", userId: owner, key: "FOOD_AND_DRINK", label: "Food and drink", kind: "spend" },
  { id: "theirs", userId: "user-b", key: "SECRET", label: "Secret", kind: "spend" },
  { id: "in", userId: null, key: "INCOME", label: "Income", kind: "income" },
];
assert.equal(pickCategory(owner, "Food and drink", cats)?.id, "mine");
assert.equal(pickCategory(owner, "income", cats)?.id, "in");
assert.equal(pickCategory(owner, "Secret", cats), null);
assert.equal(pickCategory(owner, "Nope", cats), null);

const apple = { id: "t1", userId: owner, amount: 12.99, date: "2026-12-10", merchant: "APPLE.COM/BILL" };
const other = { id: "t2", userId: "user-b", amount: 12.99, date: "2026-12-10", merchant: "APPLE.COM/BILL" };
assert.equal(matchReceipt(owner, [apple, other], { amount: 12.99, date: "2026-12-12", merchant: "Apple" }), "t1");
assert.equal(matchReceipt(owner, [apple, { ...apple, id: "t3" }], { amount: 12.99, date: "2026-12-12", merchant: "Apple" }), null);
assert.equal(matchReceipt(owner, [apple], { amount: 13.02, date: "2026-12-12", merchant: "Apple" }), null);
assert.equal(matchReceipt(owner, [apple], { amount: 12.99, date: "2026-12-06", merchant: "Apple" }), null);
assert.equal(merchantsMatch("Apple", "Apple.com/bill"), true);
assert.equal(merchantsMatch("uber", "uber eats"), false);
assert.equal(merchantsMatch("spotify", "spotify usa"), true);

const streams = [
  { id: "s1", userId: owner, merchant: "Spotify", status: "MATURE" },
  { id: "s2", userId: "user-b", merchant: "Spotify", status: "MATURE" },
  { id: "s3", userId: owner, merchant: "Spotify USA", status: "TOMBSTONED" },
];
assert.deepEqual(confirmChoice(owner, streams, "Spotify"), { kind: "one", id: "s1" });
assert.deepEqual(confirmChoice(owner, streams.filter((s) => s.id !== "s1"), "Spotify"), { kind: "none" });
assert.deepEqual(confirmChoice(owner, [...streams, { id: "s4", userId: owner, merchant: "Spotify Premium", status: "MATURE" }], "Spotify"), { kind: "many" });

const badDate = checkTransaction({ external_id: "m1", merchant: "Apple", amount: 1.2, date: "2026-02-31" }, TODAY);
assert.equal(badDate.ok, false);
if (!badDate.ok) assert.equal(badDate.error, "That date is out of range.");
const late = checkTransaction({ external_id: "m1", merchant: "Apple", amount: 1.2, date: "2026-12-15" }, TODAY);
assert.equal(late.ok, false);
const cents = checkTransaction({ external_id: "m1", merchant: "Apple", amount: 1.234, date: "2026-12-13" }, TODAY);
assert.equal(cents.ok, false);
const sneaky = checkTransaction({ external_id: "m1", merchant: "Apple", amount: 1.2, date: "2026-12-13", user_id: "user-b" }, TODAY);
assert.equal(sneaky.ok, false);
const extra = addTransactionSchema.safeParse({ external_id: "m1", merchant: "Apple", amount: 1.2, date: "2026-12-13", user_id: "user-b" });
assert.equal(extra.success, false);
const okTxn = checkTransaction({ external_id: "msg-1", merchant: "Apple", amount: 2.5, date: "2026-12-14" }, TODAY);
assert.equal(okTxn.ok, true);

const pdf = Buffer.from("%PDF-1.4\nhello").toString("base64");
assert.equal(decodeReceiptFile("application/pdf", pdf).ok, true);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]).toString("base64");
assert.equal(decodeReceiptFile("image/jpeg", jpeg).ok, true);
const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]).toString("base64");
assert.equal(decodeReceiptFile("image/png", png).ok, true);
const webp = Buffer.from("RIFF....WEBP").toString("base64");
assert.equal(decodeReceiptFile("image/webp", webp).ok, true);
const wrong = Buffer.from("not a real file!!").toString("base64");
assert.equal(decodeReceiptFile("application/pdf", wrong).ok, false);
assert.equal(decodeReceiptFile("application/pdf", "A".repeat(2_000_004)).ok, false);

const foreign = checkSubscription({ external_id: "m1", merchant: "Netflix", amount: 15, currency: "USD", frequency: "MONTHLY" }, TODAY, "AUD");
assert.equal(foreign.ok, false);
if (!foreign.ok) assert.equal(foreign.error, "That currency doesn't match your home currency.");
const home = checkSubscription({ external_id: "m1", merchant: "Netflix", amount: 15, frequency: "QUARTERLY" }, TODAY, "AUD");
assert.equal(home.ok, true);

for (const code of ["removed", "ambiguous"] as const) {
  const text = resultText(code, "should-not-appear");
  const body = JSON.parse(text) as Record<string, unknown>;
  assert.deepEqual(Object.keys(body), ["result"]);
  assert.equal(JSON.stringify(body).includes("should-not"), false);
}
const created = JSON.parse(resultText("created", "row-1")) as Record<string, unknown>;
assert.deepEqual(Object.keys(created).sort(), ["id", "result"]);
assert.equal(JSON.stringify(created).includes("Apple"), false);
assert.equal(JSON.stringify(created).includes("12.99"), false);

console.log("writes.test.ts ok");
