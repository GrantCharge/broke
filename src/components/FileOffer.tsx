"use client";

import { Check } from "lucide-react";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useMoney } from "@/components/Money";
import type { FileBlock } from "@/lib/reply";

// The model's file block. Nothing is saved until the person presses Add.
export function FileOffer({ proposed, pictures }: { proposed: FileBlock; pictures?: string[] }) {
  const router = useRouter();
  const { money, dayLabel } = useMoney();
  const [line, setLine] = useState("Checking...");
  const [canSave, setCanSave] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const key = JSON.stringify(proposed);
  const dated = proposed.date && /^\d{4}-\d{2}-\d{2}$/.test(proposed.date) ? proposed.date : "";

  useEffect(() => {
    let cancel = false;
    setLine("Checking...");
    setCanSave(false);
    setSaved(false);
    fetch("/api/assistant/file", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ proposal: JSON.parse(key) }) })
      .then((r) => r.json())
      .then((j) => {
        if (cancel) return;
        setLine(typeof j.line === "string" ? j.line : "Couldn't check that.");
        setCanSave(j.canSave === true);
      })
      .catch(() => {
        if (!cancel) setLine("Couldn't check that.");
      });
    return () => {
      cancel = true;
    };
  }, [key]);

  async function add() {
    setBusy(true);
    const image = pictures?.find((s) => /^data:image\/(png|jpeg|webp);base64,/.test(s));
    const res = await fetch("/api/assistant/file", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ proposal: proposed, save: true, ...(image ? { image } : {}) }),
    });
    const j = await res.json().catch(() => ({ line: "Couldn't save that.", saved: false }));
    setBusy(false);
    setLine(typeof j.line === "string" ? j.line : "Couldn't save that.");
    setCanSave(false);
    if (j.saved) {
      setSaved(true);
      router.refresh();
    }
  }

  return (
    <div className="rounded-2xl border border-line p-3 space-y-2 text-sm">
      <p className="font-medium">{proposed.merchant}</p>
      <p className="text-muted tabular">{money(proposed.amount, proposed.currency)}{dated ? ` · ${dayLabel(dated)}` : ""}{proposed.category ? ` · ${proposed.category}` : ""}</p>
      <p>{line}</p>
      {canSave && !saved && (
        <button type="button" onClick={add} disabled={busy} className="btn !py-1 text-sm inline-flex items-center gap-1.5">
          {busy ? "Adding..." : "Add it"}
        </button>
      )}
      {saved && <p className="inline-flex items-center gap-1.5 text-good"><Check size={14} />Added</p>}
    </div>
  );
}
