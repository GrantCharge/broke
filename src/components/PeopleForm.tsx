"use client";

import { useEffect, useState } from "react";
import { Dropdown } from "@/components/Dropdown";
import { AU_LABEL, AU_RESIDENCY, checkPerson, isEmptyPartner, TH_LABEL, TH_RESIDENCY, type Person, type Role } from "@/lib/people";
import { NOT_TAX_ADVICE } from "@/lib/tax-config";
import { createClient } from "@/utils/supabase/client";

const EMPTY = (role: Role): Person => ({ role, name: "", au_residency: null, th_residency: null, birth_date: null });
const AU_OPTIONS = AU_RESIDENCY.map((v) => ({ value: v, label: AU_LABEL[v] }));
const TH_OPTIONS = TH_RESIDENCY.map((v) => ({ value: v, label: TH_LABEL[v] }));
const today = () => new Date().toISOString().slice(0, 10);

// You and your partner: tax residency and date of birth. Stored in the people table (migration 0037).
// Private: no AI tool and no /api/mcp tool reads it.
export function PeopleForm() {
  const [people, setPeople] = useState<Person[]>([EMPTY("self"), EMPTY("partner")]);
  const [ready, setReady] = useState<boolean | null>(null); // null loading, false table missing
  const [msg, setMsg] = useState("");

  useEffect(() => {
    createClient().from("people").select("role, name, au_residency, th_residency, birth_date").then(({ data, error }) => {
      if (error) return setReady(false); // the table is missing until migration 0037 runs
      const rows = (data ?? []) as Person[];
      setPeople((["self", "partner"] as Role[]).map((r) => rows.find((x) => x.role === r) ?? EMPTY(r)));
      setReady(true);
    });
  }, []);

  if (!ready) return null;

  const set = (i: number, patch: Partial<Person>) => { setPeople(people.map((p, j) => (j === i ? { ...p, ...patch } : p))); setMsg(""); };

  async function save() {
    for (const p of people) {
      const err = checkPerson(p, today());
      if (err) return setMsg(err);
    }
    const db = createClient();
    // An empty partner row removes a partner saved before.
    if (people.some(isEmptyPartner)) {
      const { error: gone } = await db.from("people").delete().eq("role", "partner");
      if (gone) return setMsg("Could not save. Try again.");
    }
    const rows = people.filter((p) => !isEmptyPartner(p));
    const { error } = await db.from("people").upsert(rows.map((p) => ({ ...p, name: p.name.trim(), updated_at: new Date().toISOString() })), { onConflict: "user_id,role" });
    setMsg(error ? "Could not save. Try again." : "Saved");
  }

  return (
    <section id="people" className="card p-6 space-y-5 scroll-mt-6">
      <div>
        <div className="card-title">You and your partner</div>
        <p className="text-sm text-muted mt-1">Tax residency changes which rules apply to you. Only you can see this. broke never sends it to an AI or an outside assistant.</p>
      </div>
      {people.map((p, i) => (
        <div key={p.role} className="grid gap-4 @2xl:grid-cols-2">
          <div className="@2xl:col-span-2 text-sm font-medium">{p.role === "self" ? "You" : "Partner (optional)"}</div>
          <label className="space-y-1.5">
            <span className="block text-sm">Name</span>
            <input value={p.name} onChange={(e) => set(i, { name: e.target.value })} maxLength={60} aria-label={`${p.role} name`} className="select" />
          </label>
          <label className="space-y-1.5">
            <span className="block text-sm">Date of birth</span>
            <input type="date" value={p.birth_date ?? ""} max={today()} onChange={(e) => set(i, { birth_date: e.target.value || null })} aria-label={`${p.role} date of birth`} className="select" />
          </label>
          <div className="space-y-1.5">
            <span className="block text-sm">Australian tax residency</span>
            <Dropdown label="Australian tax residency" value={p.au_residency ?? ""} options={AU_OPTIONS} onChange={(v) => set(i, { au_residency: v as Person["au_residency"] })} placeholder="Choose one" />
          </div>
          <div className="space-y-1.5">
            <span className="block text-sm">Thai tax residency</span>
            <Dropdown label="Thai tax residency" value={p.th_residency ?? ""} options={TH_OPTIONS} onChange={(v) => set(i, { th_residency: v as Person["th_residency"] })} placeholder="Choose one" />
          </div>
        </div>
      ))}
      <p className="text-xs text-muted">Thai resident means 180 days or more in Thailand in a calendar year. {NOT_TAX_ADVICE}</p>
      <div className="flex items-center gap-3">
        <button onClick={save} className="btn">Save</button>
        {msg && <span className="text-sm text-muted" role="status">{msg}</span>}
      </div>
    </section>
  );
}
