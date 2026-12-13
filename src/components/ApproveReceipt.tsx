"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Modal } from "@/components/Modal";
import { useMoney } from "@/components/Money";
import { toast } from "@/components/Toast";

type Hit = { id: string; name: string; date: string; amount: number; currency: string | null; why: string };
type ReceiptInfo = { merchant: string; amount: number; currency: string | null; date: string };

// Approve one receipt from the review list: attach it to a charge, or add it as spending.
export function ApproveReceipt({ id }: { id: string }) {
  const router = useRouter();
  const { money, dayLabel } = useMoney();
  const [open, setOpen] = useState(false);
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [receipt, setReceipt] = useState<ReceiptInfo | null>(null);
  const [line, setLine] = useState("");
  const [closed, setClosed] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancel = false;
    setHits(null);
    setErr("");
    fetch(`/api/receipts/${id}/matches`)
      .then((r) => r.json())
      .then((j) => {
        if (cancel) return;
        setHits(Array.isArray(j.matches) ? j.matches : []);
        setLine(typeof j.createLine === "string" ? j.createLine : "");
        setClosed(j.closed === true);
        setReceipt(j.receipt && typeof j.receipt.merchant === "string" ? j.receipt : null);
      })
      .catch(() => {
        if (!cancel) setErr("Couldn't look for a matching charge.");
      });
    return () => {
      cancel = true;
    };
  }, [open, id]);

  async function go(body: { transactionId?: string; create?: boolean }) {
    setBusy(true);
    setErr("");
    const res = await fetch(`/api/receipts/${id}/approve`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await res.json().catch(() => ({ line: "Couldn't approve that." }));
    setBusy(false);
    if (!res.ok) {
      setErr(typeof j.line === "string" ? j.line : "Couldn't approve that.");
      return;
    }
    toast(typeof j.line === "string" ? j.line : "Approved");
    setOpen(false);
    router.refresh();
  }

  return (
    <>
      <button type="button" className="text-sm font-medium underline underline-offset-2" onClick={() => setOpen(true)}>Approve</button>
      {open && (
        <Modal label="Approve receipt" onClose={() => setOpen(false)} className="space-y-3">
          <h2 className="font-semibold">Approve this receipt</h2>
          {receipt && <p className="font-medium">{receipt.merchant} <span className="tabular">{money(receipt.amount, receipt.currency)}</span></p>}
          <p className="text-sm text-muted">Attach it to a charge, or add it as spending. Either way it leaves this list.</p>
          {hits === null && !err && <p className="text-sm text-muted">Looking for a matching charge.</p>}
          {err && <p className="text-sm text-bad">{err}</p>}
          {hits && hits.length > 0 && (
            <ul className="space-y-2">
              {hits.map((h) => (
                <li key={h.id}>
                  <button type="button" disabled={busy} onClick={() => go({ transactionId: h.id })} className="w-full text-left rounded-2xl border border-line px-3 py-2 hover:bg-[var(--hover)] disabled:opacity-50">
                    <span className="font-medium">{h.name}</span>
                    <span className="block text-xs text-muted tabular">{dayLabel(h.date)} · {money(h.amount, h.currency)}</span>
                    <span className="block text-xs text-muted">{h.why}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {hits && hits.length === 0 && !closed && <p className="text-sm text-muted">No matching charge.</p>}
          {line && <p className="text-xs text-muted">{line}</p>}
          {hits && !closed && (
            <button type="button" disabled={busy} data-autofocus onClick={() => go({ create: true })} className="btn text-sm">
              {hits.length ? "None of these. Add it as spending" : "Add it as spending"}
            </button>
          )}
        </Modal>
      )}
    </>
  );
}
