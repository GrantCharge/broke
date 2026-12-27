# Performance and invariant audit

This branch keeps every existing page, route, UI flow and API behavior. It adds measured speedups in pure hot paths and parallelizes independent database calls without changing their results.

## Benchmarks

Measured with Node 24 on the same machine, median of repeated warm runs. Before code came from `origin/main` (`0be4ef1`) via `git archive`; the script compared outputs first and they matched.

| Workload | Before | After | Speedup |
| --- | ---: | ---: | ---: |
| `nextAfter` x1000 rows, last date in the 1900s, today in 2099 | 2910.98 ms | 3.88 ms | 749.8x |
| `parseStatement` 20k row CSV (1.14 MB) and apply mapping | 98.56 ms | 25.27 ms | 3.90x |
| `findRecurring` 6000 rows for one merchant | 19.90 ms | 3.77 ms | 5.27x |
| `scrubText` 120 names over 200 lines | 1.19 ms | 0.49 ms | 2.46x |
| `mask` 120 names over 200 lines | 1.22 ms | 0.69 ms | 1.78x |
| `parseStatement` 5k row OFX | 9.42 ms | 5.39 ms | 1.75x |

Other changes avoid extra query round trips:

- `loadPlan` waits for loan payments in the same `Promise.all` as its other queries.
- Receipt review runs the home lookup and nearby transaction query together, and runs receipt chunks, transaction chunks and account currency chunks in parallel.
- Export fetches independent tables together before writing the same files in the same order.
- `rateBook` finds dates with binary search and caches tables; merchant comparison caches normalized names.
- `parseAmount` in format and statement caches locale decimal separators.
- `findRecurring` groups with push instead of copying the growing array per row.

The database path improvements were not timed against a live database because this work is not allowed to touch live servers or databases.

## Code size and the delete-half request

Deleting half of the code while preserving all behavior is not possible. Before this branch, `ba8aa73` had already removed the safe dead code (537 lines: unused retro components, Rive package, `periods.ts` and unused images). A fresh import scan found no whole unreferenced module or dead feature to remove. Removing half now would delete active pages, routes, migrations or logic.

This branch changes 10 tracked source files with +299 / -90 lines, all behavior preserving or bug fixes. The new property suite adds 501 lines and this audit adds its own document. The main reductions are removing quadratic loops, repeated regex compilation, repeated locale format construction and duplicate lookups.

## Property tests added

`src/lib/properties.test.ts` uses a fixed seed and no new dependency. Run with `node src/lib/properties.test.ts`.

- Privacy: the cached Aho-Corasick mask equals the old name-by-name regex replacement on mixed case, overlaps, Unicode, punctuation and token-like names. Mask/unmask round trips and streaming chunks match whole unmasking. Cloud summary path never leaks exact amounts.
- Money: `roundMoney` keeps sign, is nonzero for nonzero input and lands on the documented step grid.
- Statements: random valid dates round trip in compact, year-first, day-first and month-first forms with mixed separators. Amounts round trip for en-US and de-DE, with parentheses, minus and trailing minus. Quoted CSV survives `readTable`; keys stay unique and stable; `applyMapping` skips invalid rows.
- Recurring: `nextAfter` matches a brute force day loop for all cadences, including month end clamping and leap years. `findRecurring` output is sorted and internally consistent.
- Budgets: rounding, median order invariance, suggestions, `wellOff`, merge/change edits, year view, day counts and scaling obey their definitions.
- Countries and advice: US-only tools and profile fields never appear for other countries. `validSave` only keeps offered fields, goals and goal plans.
- Env file: duplicate keys cannot keep an old value after `updateEnvText`. Updates are idempotent and injection characters are rejected.
- Rules: tag merge is case-insensitive and first wins. `applyRules` first match wins and tags union. `inDays` handles wrapped ranges. `validRules` requires two letters and dedupes.
- Transfers: greedy pairing only links opposite signs, equal amounts, different accounts, within four days, with a transfer category.
- Receipts: binary searched `rateBook` equals the linear scan and is symmetric. Ranking is sorted, windowed, excludes self and returns top five. Flags pair one to one.
- Insights, debt and checkins: cash excludes CD and excluded accounts, left-to-spend and idle cash algebra hold, non-US tax profiles get no 401k match plan, payoff properties hold, `sameDollars` follows tolerance.
- Models: saved chat choice always beats an asked choice; favorites stay bounded and deduped.
- Source contracts: start checks the `next` binary and JSON first-run answer, dispatch refuses unknown providers, login copy does not promise an email code, and no test dependency was added.

## Historical fixes guarded

| Historical fix | Guard |
| --- | --- |
| Rule could sweep every transaction (comment vs implementation mismatch) | New letter-count check in `validRules`, property test for `12`, `a1`, `--` and two-letter matches |
| Env update lost when key appeared twice | `updateEnvText` fix and duplicate key property test |
| Recurring finder slow on old rows and large groups | `nextAfter` O(1), push grouping, equivalence benchmarks |
| Statement category import, CSV quoting, date and amount formats | Existing statement tests plus randomized round trips |
| Budgets use full months, median, well-off suggestions and editable suggestions | Existing budget tests plus order invariance, suggestion and change properties |
| Account history one query, fast totals RPC, rule offer past matches one query | Existing migrations and build; no query regression in pure code |
| Country tax residency and US-only tools | `toolAllowed`, `profileFields`, `validSave` properties and existing country/advice tests |
| Privacy summaries, local vs cloud levels and token round trips | Existing privacy tests plus mask equivalence and streaming properties |
| Tests use throwaway users, RLS and server-only secret access | No schema changes; build and pure tests pass |
| Exact amounts rounded and merchant names masked for cloud models | `levelFor`, summary privacy and `scrubText` properties |
| Recurring matching, transfer pairing, receipt matching, debt payoff, insights | Existing tests plus new properties listed above |
| Chat uses saved model, one dispatch module, helper tools off | Existing dispatch and helper tests; source contract for unknown provider refusal |
| Start port probing and missing `next` install | Source contract assertions |
| Login copy and sign-in code | Source contract assertions |
| Dropdown clipping, logos, PWA, backup copy and remote MCP tokens | Existing UI/MCP/backup tests and production build; these are layout, static asset or integration contracts |

Some historical fixes are deployment or third-party network flows (Supabase project creation, expired links, Plaid/Akahu consent, CI runner setup). They are covered by existing tests or source contracts where pure. Full live provider tests are intentionally excluded because this work must not touch live services or databases.

## Invariants, proofs and counterexamples

- Cloud privacy invariant: a provider other than local receives only summary level, and off receives nothing. Proven by `levelFor` and existing gate tests. `mask` preserves the old sequential longest-name-first replacement semantics, verified by the property test.
- Rule invariant: a rule must identify at least two letters. The previous code only checked string length, so `12` and `--` were counterexamples. Fixed.
- Env update invariant: after updating a key, parsing the file returns the new value once. Duplicate old lines were a counterexample. Fixed.
- `wellOff` is not symmetric in its arguments: when the suggested budget is zero and the current budget is positive, `wellOff(budget, 0)` can be true while `wellOff(0, budget)` is false. Documented in the property test instead of claiming symmetry.
- Recurring `nextAfter` invariant: result is the first scheduled date on or after today, with original day clamped to each month's length. Verified against a brute force loop.
- Receipt rate invariant: conversion factor is the latest quote date not after the transaction, else the earliest quote. Binary search matches linear scan and inverse conversion in the property test.
- Transfers invariant: pairing is greedy in input order and never reuses an incoming row. Verified by the property test.
- Statement key invariant: identical rows without bank IDs receive unique suffixes, while FITID rows keep `id:` keys. Verified by the property test.
