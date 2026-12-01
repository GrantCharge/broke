// An Australian super fund's yearly statement, typed in by hand. Statements are summary tables, not dated rows,
// so the PDF importer can't read them. Pure: the form in SuperStatement.tsx does the saving.
import { taxYear } from "./invest.ts";

const AU_YEAR: [number, number] = [7, 1];

/** The last 30 June on or before `today` (YYYY-MM-DD): the end of the most recent statement year. */
export function lastYearEnd(today: string) {
  return `${taxYear(AU_YEAR, today).from.slice(0, 4)}-06-30`;
}

/** The tax year a statement ending on `end` covers, like "2025-26", and the key the Contributions card reads. */
export function statementYear(end: string) {
  const y = taxYear(AU_YEAR, end);
  return { label: y.label, from: y.from, to: y.to, key: `super:${y.label}` };
}

/** True when the statement's year is the tax year holding `today`, so it shows on the Contributions card. */
export const isCurrentYear = (end: string, today: string) => statementYear(end).label === taxYear(AU_YEAR, today).label;

/**
 * The transaction that moves a manual investment account from `current` to the statement's `closing` balance.
 * For a manual investment account, balance = current_balance minus the sum of amounts (migration 0031),
 * so a rise of X is an amount of -X. Ignored, so the change isn't counted as income or spending.
 * Null when the balance already matches.
 */
export function balanceEntry(current: number, closing: number, end: string) {
  const change = Math.round((closing - current) * 100) / 100;
  if (!change) return null;
  return { date: end, amount: -change, name: `Super statement to ${end}`, ignored: true, manual: true };
}

/** Super accounts among manual accounts: investment type and named or typed as super. */
export const isSuper = (a: { type: string | null; subtype?: string | null; name: string }) =>
  a.type === "investment" && /super|smsf/i.test(`${a.subtype ?? ""} ${a.name}`);
