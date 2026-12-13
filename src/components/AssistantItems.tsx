"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { ApproveReceipt } from "@/components/ApproveReceipt";
import { toast } from "@/components/Toast";
import { createClient } from "@/utils/supabase/client";

// Removes one row the outside assistant added. The database only allows that delete for the owner.
export function RemoveAssistant({ table, id, what }: { table: "receipts" | "recurring"; id: string; what: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="text-xs text-muted hover:text-bad"
      disabled={busy}
      onClick={async (e) => {
        e.stopPropagation();
        e.preventDefault();
        setBusy(true);
        const { data, error } = await createClient().from(table).delete().eq("id", id).select("id");
        if (error || !data?.length) {
          setBusy(false);
          toast("Couldn't remove that.");
          return;
        }
        toast(`${what} removed`);
        router.refresh();
      }}
    >
      Remove
    </button>
  );
}

export type ReceiptReviewRow = {
  id: string;
  merchant: string;
  amount: string;
  when: string;
  note: string | null;
  category: string | null;
  file: boolean;
  assistant_name: string;
};

// Receipts that did not match a transaction. They are not counted as spending.
export function ReceiptReview({ rows }: { rows: ReceiptReviewRow[] }) {
  if (!rows.length) return null;
  return (
    <section className="card overflow-hidden">
      <div className="px-6 py-4 border-b border-line">
        <div className="section-label">Receipts to review</div>
        <p className="text-sm text-muted mt-1">Filed by your outside assistant. These are not counted as spending until you approve them. Approve can attach one to a charge, or add it as spending. Remove one if it does not belong.</p>
      </div>
      <ul>
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-x-4 gap-y-2 px-6 py-4 border-b border-line last:border-0">
            <div className="flex-1 min-w-0">
              <div className="font-medium truncate">{r.merchant}</div>
              <div className="text-xs text-muted">
                {r.when}{r.category ? ` · ${r.category}` : ""} · Added by outside assistant ({r.assistant_name})
              </div>
              {r.note && <div className="text-xs text-muted mt-1">{r.note}</div>}
            </div>
            <span className="tabular font-medium">{r.amount}</span>
            {r.file && <a className="text-sm underline underline-offset-2" href={`/api/receipts/${r.id}`}>View file</a>}
            <ApproveReceipt id={r.id} />
            <RemoveAssistant table="receipts" id={r.id} what="Receipt" />
          </li>
        ))}
      </ul>
    </section>
  );
}
