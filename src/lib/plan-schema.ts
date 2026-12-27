// The AI plan reply: zod schemas and parsePlan. Kept out of plan.ts so browser bundles that import plan.ts's
// pure helpers (MoneyPlan.tsx) do not ship zod. Server-side only.
import { z } from "zod";
import {
  allowLinks, EFFORTS, KINDS, KEEP_MIN, ladder, ladderSort, SECTIONS, sameNumbers, sectionOf, stepOf,
  type Facts, type Section, type Step,
} from "./plan.ts";

const r = Math.round;
const words = (s: string) => new Set(s.toLowerCase().match(/[a-z0-9()]{4,}/g) ?? []);
const overlaps = (a: string, b: string) => { const w = words(b); return [...words(a)].some((x) => w.has(x)); };

const Effort = z.enum(EFFORTS);
export const MessageSchema = z.object({
  to: z.string().min(1).max(80),
  channel: z.enum(["email", "sms", "call"]),
  subject: z.string().max(140).optional(),
  body: z.string().min(1).max(2000),
});
export const LinkSchema = z.object({ label: z.string().min(1).max(60), url: z.string().min(1).max(500) });
export const MoveSchema = z.object({
  ref: z.string().max(80).default("other"),
  kind: z.enum(KINDS),
  title: z.string().min(3).max(120),
  why: z.string().min(3).max(320),
  yearly_impact: z.number().finite().min(0).max(1e7),
  effort: Effort,
  steps: z.array(z.string().min(2).max(240)).min(3).transform((s) => s.slice(0, 6)),
  message: MessageSchema.nullish(),
  links: z.array(LinkSchema).max(4).nullish(),
  confidence: z.enum(["high", "medium", "low"]),
  section: z.enum(SECTIONS).nullish(),
});
// deadline, step, once and gate: set in code only (the AI can't move a date, a rung or the affordability gate).
// message.phone: only from verified data, never from the model.
export type Move = Omit<z.output<typeof MoveSchema>, "section" | "message"> & {
  links: z.output<typeof LinkSchema>[]; section: Section; deadline: string | null; step: Step; once: boolean; gate: string | null;
  message?: (z.output<typeof MessageSchema> & { phone?: string }) | null;
};
const PlanSchema = z.object({ summary: z.string().max(400).optional(), moves: z.array(z.unknown()).max(20) });

const clean = (s: string) => s.replace(/\s*[—–]\s*/g, ", ").trim();
const cleanMove = (m: Move): Move => ({
  ...m, title: clean(m.title), why: clean(m.why), steps: m.steps.map(clean),
  message: m.message ? { ...m.message, body: m.message.body.replace(/—/g, ",") } : m.message,
});

// New credit the model might add on its own.
const CREDIT = /\b(card|bonus|credit|balance transfer|apply)\b/i;
const TAX_ADVANTAGED = /401\(?k\)?|\bira\b|\bhsa\b|403\(?b\)?/i;

// Code moves that always stay, whatever their value: the ladder's first six steps and the spending reviews.
const PINNED = (c: Move) => c.yearly_impact >= KEEP_MIN || c.step <= 6 || /^(subs|spike:|tax:withholding)/.test(c.ref);

export function parsePlan(text: string, f: Facts, candidates: Move[]): { summary: string | null; moves: Move[]; dropped: number } | { error: string } {
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return { error: "No JSON object found. Reply with only the JSON object." };
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start, end + 1));
  } catch (e) {
    return { error: `Invalid JSON: ${(e as Error).message}` };
  }
  const top = PlanSchema.safeParse(raw);
  if (!top.success) return { error: `Wrong shape: ${top.error.issues.map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}` };
  const L = ladder(f);
  const byRef = new Map(candidates.map((c) => [c.ref, c]));
  const parsed = top.data.moves.map((m) => MoveSchema.safeParse(m));
  const named = new Set(parsed.flatMap((p) => (p.success && byRef.has(p.data.ref) ? [p.data.ref] : [])));
  const moves: Move[] = [];
  let dropped = 0;
  const seen = new Set<string>();
  for (const p of parsed) {
    if (!p.success) { dropped++; continue; }
    const d = p.data;
    // A candidate the model kept under a new ref: same kind and section, a shared word in the title, not named elsewhere.
    const sec = sectionOf({ ref: d.ref, kind: d.kind, section: d.section });
    const cand = byRef.get(d.ref) ?? candidates.find((c) => !seen.has(c.ref) && !named.has(c.ref) && c.kind === d.kind && c.section === sec && overlaps(c.title, d.title));
    if (!cand && !L.creditOk && (d.kind === "card" || d.kind === "signup") && CREDIT.test(`${d.title} ${d.why}`) && !/interest/i.test(d.title)) { dropped++; continue; }
    const ref = cand ? cand.ref : `other:${d.title.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 60)}`;
    if (seen.has(ref)) { dropped++; continue; }
    seen.add(ref);
    if (cand) {
      const ok = sameNumbers([d.title, d.why, ...d.steps, d.message?.body ?? ""].join(" "), cand);
      moves.push(cleanMove({
        // The code title always wins: it is already plain, and a model echo of a placeholder can change its case.
        ...d, ref, title: cand.title, why: ok ? d.why : cand.why, steps: ok ? d.steps : cand.steps,
        message: d.message && ok ? { ...d.message, phone: cand.message?.phone } : cand.message ?? null,
        section: cand.section, step: cand.step, once: cand.once, gate: cand.gate, deadline: cand.deadline, links: cand.links,
        yearly_impact: r(Math.min(d.yearly_impact, cand.yearly_impact)),
      }));
    } else {
      const step = TAX_ADVANTAGED.test(d.title) ? 6 : stepOf({ ref, kind: d.kind });
      const held = step === 6 && (L.carrying || !L.cushion);
      moves.push(cleanMove({
        ...d, ref, section: sec, step, once: false, gate: held ? "Once the steps above are done." : null, deadline: null,
        message: d.message ? { ...d.message } : null,
        yearly_impact: held ? 0 : r(d.yearly_impact),
        confidence: d.confidence === "high" ? "medium" : d.confidence,
        links: allowLinks(d.links, f.allowedUrls).filter((l) => !l.url.includes("?set=")),
      }));
    }
  }
  if (!moves.length) return { error: dropped ? `All ${dropped} moves failed validation against the schema.` : "No moves." };
  for (const c of candidates) if (PINNED(c) && !seen.has(c.ref)) moves.push(c);
  return { summary: top.data.summary ? clean(top.data.summary) : null, moves: ladderSort(moves), dropped };
}

