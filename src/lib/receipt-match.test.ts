// Run: node src/lib/receipt-match.test.ts
import assert from "node:assert/strict";
import { createSpendingLine, flagsFor, matchWhy, rankMatches, rateBook, type Charge, type RateBook } from "./receipt-match.ts";

const HOME = "AUD";
const none: RateBook = (from, to) => (from.toUpperCase() === to.toUpperCase() ? 1 : null);
const fx: RateBook = (from, to) => {
  const f = from.toUpperCase();
  const t = to.toUpperCase();
  if (f === t) return 1;
  if (f === "THB" && t === "AUD") return 0.045;
  if (f === "AUD" && t === "THB") return 1 / 0.045;
  return null;
};

const apple: Charge = { id: "receipt", merchant: "Apple (iCloud+ 50 GB)", amount: 4.49, currency: "AUD", date: "2026-11-24" };
const paypal: Charge = { id: "bank-apple", merchant: "PAYPAL *APPLE.COM/BILL", amount: 4.49, currency: "AUD", date: "2026-11-24" };
const visaOnly: Charge = { id: "bank-visa", merchant: "VISA APPLE PAY", amount: 4.49, currency: "AUD", date: "2026-11-24" };
const coffee: Charge = { id: "bank-coffee", merchant: "Blue Bottle Coffee", amount: 4.49, currency: "AUD", date: "2026-11-24" };

// Approve by attaching: a PayPal or Apple Pay descriptor is suggested ahead of an unrelated charge.
{
  const hits = rankMatches(apple, [coffee, visaOnly, paypal], HOME, none);
  assert.equal(hits[0]?.id, "bank-apple");
  assert.equal(hits[0]?.amountCompared, true);
  assert.equal(hits.some((h) => h.id === "bank-visa"), false);
  assert.equal(hits.some((h) => h.id === "bank-coffee"), false);
  assert.match(matchWhy(hits[0]!), /Same merchant, amount and day/);
}

// A Thai receipt can match the AUD card charge once the amount is converted.
{
  const receipt: Charge = { id: "receipt-th", merchant: "Decathlon Thailand", amount: 890, currency: "THB", date: "2026-11-09" };
  const bank: Charge = { id: "bank-dec", merchant: "DECATHLON", amount: 40.05, currency: "AUD", date: "2026-11-10" };
  const far: Charge = { id: "bank-far", merchant: "DECATHLON", amount: 40.05, currency: "AUD", date: "2026-12-20" };
  const hits = rankMatches(receipt, [far, bank], HOME, fx);
  assert.deepEqual(hits.map((h) => h.id), ["bank-dec"]);
  assert.equal(hits[0]?.amountCompared, true);
}

// No rate: still suggest the merchant, and do not treat the amounts as the same.
{
  const receipt: Charge = { id: "receipt-th", merchant: "Decathlon Thailand", amount: 890, currency: "THB", date: "2026-11-09" };
  const bank: Charge = { id: "bank-dec", merchant: "DECATHLON BANGKOK", amount: 40.05, currency: null, date: "2026-11-11" };
  const hits = rankMatches(receipt, [bank], HOME, none);
  assert.equal(hits[0]?.id, "bank-dec");
  assert.equal(hits[0]?.amountCompared, false);
  assert.match(matchWhy(hits[0]!), /different currencies/);
}

// Approve as new spending: nothing to attach, and a later bank row is flagged instead of counted twice.
{
  const receipt: Charge = { id: "receipt-new", merchant: "Jetstar", amount: 180, currency: "AUD", date: "2026-11-01" };
  assert.equal(rankMatches(receipt, [coffee], HOME, none).length, 0);
  const filed: Charge = { id: "manual-jet", merchant: "Jetstar", amount: 180, currency: "AUD", date: "2026-11-01" };
  const later: Charge = { id: "bank-jet", merchant: "JETSTAR AIRWAYS", amount: 180, currency: "AUD", date: "2026-11-02" };
  const other: Charge = { id: "bank-other", merchant: "JETSTAR AIRWAYS", amount: 90, currency: "AUD", date: "2026-11-02" };
  const flags = flagsFor([other, later, coffee], [filed], HOME, none);
  assert.deepEqual(flags, [{ id: "bank-jet", duplicateOf: "manual-jet" }]);
}

// A converted Thai amount flags the later AUD charge. Without a rate it does not.
{
  const filed: Charge = { id: "manual-dec", merchant: "Decathlon Thailand", amount: 890, currency: "THB", date: "2026-11-09" };
  const later: Charge = { id: "bank-dec", merchant: "DECATHLON", amount: 40.05, currency: "AUD", date: "2026-11-12" };
  assert.deepEqual(flagsFor([later], [filed], HOME, fx), [{ id: "bank-dec", duplicateOf: "manual-dec" }]);
  assert.deepEqual(flagsFor([later], [filed], HOME, none), []);
}

// Two bank rows for one filed receipt: only the closer one is flagged.
{
  const filed: Charge = { id: "manual", merchant: "Apple (1Password Family Annual)", amount: 79, currency: "AUD", date: "2026-11-02" };
  const near: Charge = { id: "near", merchant: "PAYPAL *1PASSWORD", amount: 79, currency: "AUD", date: "2026-11-02" };
  const far: Charge = { id: "far", merchant: "PAYPAL *1PASSWORD", amount: 79, currency: "AUD", date: "2026-11-08" };
  assert.deepEqual(flagsFor([far, near], [filed], HOME, none), [{ id: "near", duplicateOf: "manual" }]);
}

assert.equal(createSpendingLine({ currency: "AUD", home: "AUD", category: null, hasRate: true }), "Add it as spending.");
assert.equal(createSpendingLine({ currency: null, home: "AUD", category: "Shopping", hasRate: true }), "Add it as spending. Category: Shopping.");
assert.match(createSpendingLine({ currency: "THB", home: "AUD", category: "Shopping", hasRate: true }), /Add it as spending in THB\. Totals convert it to AUD\. Category: Shopping\./);
assert.match(createSpendingLine({ currency: "THB", home: "AUD", category: null, hasRate: false }), /No exchange rate for THB/);

// The stored EUR rates cross the same way as public.fx, and a missing day uses the nearest one.
{
  const book = rateBook([
    { date: "2026-11-09", quote: "AUD", rate: 1.6 },
    { date: "2026-11-09", quote: "THB", rate: 36 },
  ]);
  const got = book("THB", "AUD", "2026-11-12");
  assert.ok(got != null && Math.abs(got - 1.6 / 36) < 1e-9);
  assert.equal(book("THB", "USD", "2026-11-09"), null);
  assert.equal(book("AUD", "AUD", "2026-11-09"), 1);
}

console.log("receipt-match ok");
