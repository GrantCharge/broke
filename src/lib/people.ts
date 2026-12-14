// The people in a household (you and a partner) and their tax residency. Pure, no "@/" imports.
// Private: birth dates and residency stay in the app. They never go to /api/mcp or to a cloud model.
import { TH } from "./tax-config.ts";

export const AU_RESIDENCY = ["resident", "foreign_resident"] as const;
export const TH_RESIDENCY = ["resident", "non_resident"] as const;
export type AuResidency = (typeof AU_RESIDENCY)[number];
export type ThResidency = (typeof TH_RESIDENCY)[number];
export type Role = "self" | "partner";

export type Person = {
  role: Role;
  name: string;
  au_residency: AuResidency | null;
  th_residency: ThResidency | null;
  birth_date: string | null; // YYYY-MM-DD
};

export const AU_LABEL: Record<AuResidency, string> = { resident: "Australian resident", foreign_resident: "Foreign resident" };
export const TH_LABEL: Record<ThResidency, string> = { resident: "Thai resident (180 days or more)", non_resident: "Not a Thai resident" };

// Thai tax residency for a calendar year, from days spent in Thailand.
export const thaiResidency = (days: number): ThResidency => (days >= TH.residentDays.value ? "resident" : "non_resident");

// Whole years of age on `today` (both YYYY-MM-DD), or null with no valid birth date.
export function ageOn(birth: string | null, today: string): number | null {
  if (!birth || !/^\d{4}-\d{2}-\d{2}$/.test(birth) || Number.isNaN(Date.parse(birth))) return null;
  const [by, bm, bd] = birth.split("-").map(Number);
  const [ty, tm, td] = today.split("-").map(Number);
  return ty - by - (tm < bm || (tm === bm && td < bd) ? 1 : 0);
}

// A partner with nothing filled in. Saving an empty partner row deletes the partner.
export const isEmptyPartner = (p: Person) => p.role === "partner" && !p.name.trim() && !p.au_residency && !p.th_residency && !p.birth_date;

// An error message for the form, or null when the person can be saved.
export function checkPerson(p: Person, today: string): string | null {
  if (p.name.trim().length > 60) return "Use 60 characters or fewer for the name.";
  if (p.au_residency && !AU_RESIDENCY.includes(p.au_residency)) return "Pick a valid Australian residency.";
  if (p.th_residency && !TH_RESIDENCY.includes(p.th_residency)) return "Pick a valid Thai residency.";
  if (p.birth_date) {
    const age = ageOn(p.birth_date, today);
    if (age == null) return "Use a real date of birth.";
    if (age < 0 || age > 120) return "Check the date of birth.";
  }
  return null;
}
