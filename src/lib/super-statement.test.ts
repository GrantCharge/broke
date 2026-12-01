// Run: node src/lib/super-statement.test.ts
import assert from "node:assert/strict";
import { balanceEntry, isCurrentYear, isSuper, lastYearEnd, statementYear } from "./super-statement.ts";

// The statement year ends on the last 30 June.
assert.equal(lastYearEnd("2026-12-01"), "2026-06-30");
assert.equal(lastYearEnd("2026-07-01"), "2026-06-30");
assert.equal(lastYearEnd("2026-06-29"), "2025-06-30");

// A statement to 30 June 2026 covers 2025-26, and that is the key the Contributions card reads.
assert.deepEqual(statementYear("2026-06-30"), { label: "2025-26", from: "2025-07-01", to: "2026-06-30", key: "super:2025-26" });
assert.equal(isCurrentYear("2026-06-30", "2026-12-01"), false);
assert.equal(isCurrentYear("2027-06-30", "2026-12-01"), true);

// Balance = current_balance minus the sum of amounts, so a rise is a negative amount.
assert.deepEqual(balanceEntry(100000, 112345.67, "2027-06-30"), { date: "2027-06-30", amount: -12345.67, name: "Super statement to 2027-06-30", ignored: true, manual: true });
assert.equal(balanceEntry(100000, 95000, "2027-06-30")!.amount, 5000);
assert.equal(balanceEntry(100000, 100000, "2027-06-30"), null);
assert.equal(balanceEntry(0.1, 0.3, "2027-06-30")!.amount, -0.2);

assert.equal(isSuper({ type: "investment", name: "Netwealth Super" }), true);
assert.equal(isSuper({ type: "investment", subtype: "superannuation", name: "Netwealth" }), true);
assert.equal(isSuper({ type: "depository", name: "Super saver" }), false);
console.log("super-statement ok");
