import assert from "node:assert/strict";
import { isEmptyPartner, ageOn, checkPerson, thaiResidency, type Person } from "./people.ts";
import { NOT_TAX_ADVICE, TH } from "./tax-config.ts";

// Thai residency: 180 days or more.
assert.equal(thaiResidency(179), "non_resident");
assert.equal(thaiResidency(180), "resident");

// Age on a date, birthday not yet reached.
assert.equal(ageOn("1965-06-15", "2026-06-14"), 60);
assert.equal(ageOn("1965-06-15", "2026-06-15"), 61);
assert.equal(ageOn(null, "2026-01-01"), null);
assert.equal(ageOn("not a date", "2026-01-01"), null);

const p: Person = { role: "self", name: "Me", au_residency: "foreign_resident", th_residency: "resident", birth_date: "1973-01-01" };
assert.equal(checkPerson(p, "2026-12-14"), null);
assert.match(checkPerson({ ...p, birth_date: "2030-01-01" }, "2026-12-14")!, /Check/);
assert.match(checkPerson({ ...p, au_residency: "us" as never }, "2026-12-14")!, /Australian/);
assert.match(checkPerson({ ...p, name: "x".repeat(61) }, "2026-12-14")!, /60/);

// Every config value is dated and has a source link.
for (const v of Object.values(TH)) {
  assert.match(v.checked, /^\d{4}-\d{2}-\d{2}$/);
  assert.match(v.source, /^https:\/\//);
}
assert.match(NOT_TAX_ADVICE, /not tax advice/);

// An empty partner row is one to delete. "self" is never deleted.
const blank = { role: "partner" as const, name: "  ", au_residency: null, th_residency: null, birth_date: null };
assert.equal(isEmptyPartner(blank), true);
assert.equal(isEmptyPartner({ ...blank, role: "self" }), false);
assert.equal(isEmptyPartner({ ...blank, name: "Sam" }), false);
assert.equal(isEmptyPartner({ ...blank, birth_date: "1970-01-01" }), false);
assert.equal(isEmptyPartner({ ...blank, th_residency: "resident" }), false);

console.log("people ok");
