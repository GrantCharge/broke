// Run: node src/lib/chat-file.test.ts
import assert from "node:assert/strict";
import { chatExternalId, filePlan, readProposal, savedLine } from "./chat-file.ts";

const TODAY = "2026-12-13";
const owner = "user-a";
const proposal = { kind: "receipt", merchant: "Google", amount: 5, currency: "aud", date: "2026-12-12", note: "Google One" };

{
  const read = readProposal(proposal, TODAY, "AUD");
  assert.equal(read.ok, true);
  if (!read.ok) throw new Error("proposal");
  assert.equal(read.kind, "receipt");
  assert.equal(read.input.currency, "AUD");
  assert.match(String(read.input.external_id), /^chat-[0-9a-f]{40}$/);
  assert.equal(chatExternalId("receipt", "Google", 5, "2026-12-12", "AUD"), read.input.external_id);
  assert.equal(chatExternalId("receipt", " google ", 5, "2026-12-12", "aud"), read.input.external_id);
}

const txn = { id: "t1", userId: owner, amount: 5, date: "2026-12-12", merchant: "Google" };
const base = { ownerId: owner, prior: null, transactions: [] as typeof txn[], receipts: [] as typeof txn[], subscriptions: [], merchant: "Google", amount: 5, date: "2026-12-12" };

{
  const attach = filePlan({ ...base, kind: "receipt", transactions: [txn] });
  assert.equal(attach.action, "attach");
  assert.equal(attach.canSave, true);
  assert.match(attach.preview, /matches a charge/);
}

{
  const review = filePlan({ ...base, kind: "receipt" });
  assert.equal(review.action, "review");
  assert.equal(review.canSave, true);
  assert.match(review.preview, /Receipts to review/);
}

assert.equal(filePlan({ ...base, kind: "receipt", prior: { userId: owner, removed: true, targetLive: false, targetId: "r1" } }).action, "removed");
assert.equal(savedLine("standalone", "kept"), "Added. It's in Receipts to review, and it isn't counted as spending. The picture is kept with it.");
assert.match(savedLine("attached", "dropped"), /too big to keep/);
assert.equal(savedLine("created", "none"), "Added.");
assert.equal(readProposal({ kind: "receipt", merchant: "Google", amount: -1 }, TODAY, "AUD").ok, false);

console.log("chat-file ok");
