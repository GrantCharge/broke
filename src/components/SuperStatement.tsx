"use client";

import { X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Dropdown } from "@/components/Dropdown";
import { Modal } from "@/components/Modal";
import { useMoney } from "@/components/Money";
import { toast } from "@/components/Toast";
import { balanceEntry, isCurrentYear, lastYearEnd, statementYear } from "@/lib/super-statement";
import { createClient, updateMeta } from "@/utils/supabase/client";

export type SuperAcct = { id: string; label: string; balance: number };
const NEW = "new";

// Australia only. A super statement is a yearly summary, not dated rows, so the closing balance and before-tax
// contributions are typed in. A new fund becomes a manual investment account; a later statement for the same fund
// adds one ignored entry that moves the balance to the new closing figure.
export function SuperStatement({ supers, trigger }: { supers: SuperAcct[]; trigger: (open: () => void) => React.ReactNode }) {
  const router = useRouter();
  const { money, parseAmount, currency: home } = useMoney();
  const today = new Date().toISOString().slice(0, 10);
  const blank = () => ({ account: supers[0]?.id ?? NEW, name: "", end: lastYearEnd(today), closing: "", concessional: "" });
  const [open, setOpen] = useState(false);
  const [f, setF] = useState(blank);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const year = /^\d{4}-\d{2}-\d{2}$/.test(f.end) ? statementYear(f.end) : null;

  const close = () => (setOpen(false), setF(blank()), setErr(""));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const closing = Math.abs(parseAmount(f.closing));
    const concessional = f.concessional.trim() ? Math.abs(parseAmount(f.concessional)) : null;
    if (f.account === NEW && !f.name.trim()) return setErr("Add the fund's name.");
    if (!year || f.end > today) return setErr("Add the date the statement runs to.");
    if (Number.isNaN(closing)) return setErr("Add the closing balance.");
    if (concessional != null && Number.isNaN(concessional)) return setErr("Before-tax contributions must be an amount.");
    setBusy(true);
    setErr("");
    const sb = createClient();
    let name: string;
    if (f.account === NEW) {
      name = f.name.trim();
      const { error } = await sb.from("accounts").insert({
        name, type: "investment", subtype: "superannuation", current_balance: closing, manual: true,
        // Super is always in AUD. Home stays null so it follows home (migration 0015).
        ...(home !== "AUD" ? { currency: "AUD" } : {}),
      });
      if (error) return setBusy(false), setErr(/manual/.test(error.message) ? "Manual accounts need a database update. Open Setup to run it." : "Couldn't save that account.");
    } else {
      const acct = supers.find((a) => a.id === f.account)!;
      name = acct.label;
      const row = balanceEntry(acct.balance, closing, f.end);
      if (row) {
        const { error } = await sb.from("transactions").insert({ ...row, account_id: acct.id, merchant_name: row.name });
        if (error) return setBusy(false), setErr("Couldn't update the balance.");
      }
    }
    if (concessional != null) {
      const { data } = await sb.auth.getUser(); // latest copy, so other years' figures stay
      const all = { ...(data.user?.user_metadata?.contributed ?? {}) } as Record<string, number>;
      all[year.key] = concessional;
      await updateMeta(sb, { data: { contributed: all } });
    }
    setBusy(false);
    close();
    toast(`${name} saved at ${money(closing, "AUD")}`);
    router.push("/accounts");
    router.refresh();
  }

  return (
    <>
      {trigger(() => setOpen(true))}
      {open && (
        <Modal label="Add a super statement" onClose={close}>
          <form onSubmit={submit} className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="card-title">Add a super statement</div>
              <button type="button" aria-label="Close" onClick={close} className="p-2 -mr-2 rounded-full hover:bg-[var(--hover)]"><X size={18} /></button>
            </div>
            <p className="text-sm text-muted">Copy two figures from your fund&apos;s annual statement. Nothing is uploaded.</p>
            {supers.length > 0 && (
              <div className="space-y-1.5">
                <span className="block text-sm font-medium">Fund</span>
                <Dropdown label="Fund" value={f.account} onChange={(account) => setF({ ...f, account })} placeholder="Choose a fund"
                  options={[...supers.map((a) => ({ value: a.id, label: a.label, hint: `Now ${money(a.balance, "AUD")}` })), { value: NEW, label: "New fund" }]} />
              </div>
            )}
            {f.account === NEW && (
              <label className="block space-y-1.5">
                <span className="text-sm font-medium">Fund name</span>
                <input data-autofocus value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="Netwealth Super" className="select" />
              </label>
            )}
            <label className="block space-y-1.5">
              <span className="text-sm font-medium">Statement runs to</span>
              <input type="date" value={f.end} max={today} onChange={(e) => setF({ ...f, end: e.target.value })} className="select tabular" />
              {year && <span className="block text-xs text-muted">The {year.label} tax year. Most statements run to 30 June.</span>}
            </label>
            <label className="block space-y-1.5">
              <span className="text-sm font-medium">Closing balance</span>
              <input inputMode="decimal" value={f.closing} onChange={(e) => setF({ ...f, closing: e.target.value })} placeholder={money(0, "AUD")} className="select tabular" />
            </label>
            <label className="block space-y-1.5">
              <span className="text-sm font-medium">Before-tax contributions (optional)</span>
              <input inputMode="decimal" value={f.concessional} onChange={(e) => setF({ ...f, concessional: e.target.value })} placeholder={money(0, "AUD")} className="select tabular" />
              <span className="block text-xs text-muted">
                Employer and salary sacrifice, often called concessional. They count toward the yearly cap.
                {year && !isCurrentYear(f.end, today) && " This is a past tax year, so it won't change this year's cap on the Contributions card."}
              </span>
            </label>
            {err && <p className="text-sm text-bad">{err}</p>}
            <button disabled={busy} className="btn-primary w-full !py-2.5">{busy ? "Saving..." : "Save statement"}</button>
          </form>
        </Modal>
      )}
    </>
  );
}
