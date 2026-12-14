# Plan: make broke fit Australians living in Thailand

Source: the owner's build brief (December 2026). This file is the short plan that comes before code.

## What the repo already has

- Next.js 15 app router, Supabase (auth, Postgres, row-level security). Migrations in `supabase/migrations/`, applied at start. Latest: `0036_receipt_approve.sql`.
- The profile lives in `auth.users.user_metadata.profile` (`src/components/ProfileForm.tsx`).
- Country is already a setting: `src/lib/countries.ts` (`countryOf`, `TaxModule`). AU has `tax: "au"`, `cards: false`.
- US rules are mostly gated already:
  - `src/lib/tax.ts` (IRS tables) feeds `plan-facts.ts` only when `country.code === "US"`.
  - Profile questions come from `profileFields(country)` in `src/lib/advice.ts`.
  - Cards and card bills show only where `country.cards` is true.
  - Bonus offers are all `country: "US"` and are filtered out elsewhere.
  - `invest.ts` has AU super rooms (`LOCAL.au`).
- Leaks found:
  - `matchCheck` (401(k) match) runs on whatever `profile.match` holds, with no country check. A profile that moved from US to AU keeps the old answer.
  - The HSA and 401(k) room move in `plan.ts` is gated by `f.tax`, not by country. Safe today, fragile.
  - No "not tax advice" note next to tax numbers.
  - No per-person residency, and no place for dated AU and Thai constants.
- Partner share (`0009_partner_sharing.sql`) is read-only by account.
- Remote MCP (`/api/mcp`) reads named tables through `src/lib/mcp`. New tables stay off it unless added there.

## Build order (one PR each, never merged by the builder)

| PR | Item | Migration |
|---|---|---|
| 1 | Residency profile per person, AU and Thai tax config, hard US gates, tax note | `0037_people.sql` |
| 2 | Off-server backup, restore script, Export all my data, backup health | `0038_backup_runs.sql` |
| 3 | Wise feed and FX cost | `0039_fx_transfers.sql` |
| 4 | Thai remittance ledger | `0040_remittance_source.sql` |
| 5 | Key dates and visa money test | `0041_reminders.sql` |
| 6+ | Phase 3 and 4 items, in brief order | next free numbers |

## Rules kept in every PR

- Additive migrations only. `create ... if not exists`, `add column if not exists`. No drops, no rewrites.
- Every new table has row-level security, owner only.
- AU and Thai constants live in `src/lib/tax-config.ts`, each with a date and a source link.
- US paths stay as they are for a US profile, so upstream merges stay easy.
- Personal fields (date of birth, residency, ID numbers) never go through `/api/mcp` or the cloud AI gate.
- Tests: pure `node src/lib/<name>.test.ts`, covering both a US and an AU profile.
