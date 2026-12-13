"use client";

import { useCallback, useEffect, useState } from "react";

type Row = { id: string; name: string; prefix: string; created_at: string; last_used_at: string | null };

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "Not used yet";

export function McpTokens() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [name, setName] = useState("");
  const [secret, setSecret] = useState<string | null>(null);
  const [freshId, setFreshId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [origin, setOrigin] = useState("");
  const [confirmId, setConfirmId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/settings/tokens", { cache: "no-store" });
      if (!res.ok) {
        setError(await res.text());
        setRows([]);
        return;
      }
      const body = (await res.json()) as { tokens: Row[] };
      setRows(body.tokens);
      setError("");
    } catch {
      setError("Couldn't load tokens.");
      setRows([]);
    }
  }, []);

  useEffect(() => {
    setOrigin(window.location.origin);
    load();
  }, [load]);

  async function create() {
    setBusy(true);
    setError("");
    setCopied(false);
    try {
      const res = await fetch("/api/settings/tokens", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name }),
      });
      if (!res.ok) {
        setError(await res.text());
        return;
      }
      const body = (await res.json()) as Row & { token: string };
      setSecret(body.token);
      setFreshId(body.id);
      setName("");
      await load();
    } catch {
      setError("Couldn't create that token.");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/settings/tokens", {
        method: "DELETE",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id }),
      });
      setConfirmId(null);
      if (!res.ok) {
        setError(await res.text());
        return;
      }
      if (id === freshId) setSecret(null);
      await load();
    } catch {
      setError("Couldn't revoke that token.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret);
      setCopied(true);
    } catch {
      setError("Couldn't copy. Select the token and copy it.");
    }
  }

  const url = origin ? `${origin}/api/mcp` : "/api/mcp";

  return (
    <section className="card p-6 space-y-4">
      <div className="space-y-1">
        <h3 className="font-semibold">Outside assistant</h3>
        <p className="text-sm text-muted">
          A personal access token lets an assistant you run read the same summaries as Ask broke. It cannot change your data. You see the token once.
        </p>
      </div>

      <div className="space-y-1 text-sm">
        <p>Point the assistant at this URL and send the token as a Bearer header.</p>
        <code className="block font-mono text-[13px] rounded-lg border border-line px-3 py-2 break-all">{url}</code>
        <code className="block font-mono text-[13px] rounded-lg border border-line px-3 py-2 break-all">Authorization: Bearer broke_…</code>
        <p className="text-muted">Amounts are rounded and names are placeholders. If AI is off, the token is refused.</p>
      </div>

      {secret && (
        <div className="space-y-2 rounded-xl border border-line p-3">
          <p className="text-sm">Copy this token now. broke does not keep it, and it will not be shown again.</p>
          <code className="block font-mono text-[13px] rounded-lg border border-line px-3 py-2 break-all">{secret}</code>
          <button type="button" className="btn" onClick={copy}>{copied ? "Copied" : "Copy token"}</button>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input
          className="input max-w-xs"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Name, such as Grok"
          aria-label="Token name"
          maxLength={60}
          disabled={busy}
        />
        <button type="button" className="btn-primary" disabled={busy || !name.trim()} onClick={create}>
          {busy ? "Saving…" : "Create token"}
        </button>
      </div>
      {error && <p className="text-sm text-bad">{error}</p>}

      {rows === null ? (
        <div className="h-16 animate-pulse rounded-xl bg-[var(--hover)]" aria-busy="true" />
      ) : rows.length === 0 ? (
        error ? null : <p className="text-sm text-muted">No tokens yet.</p>
      ) : (
        <ul className="divide-y divide-line">
          {rows.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
              <div className="min-w-0">
                <div className="font-medium">{r.name}</div>
                <div className="text-muted font-mono text-[12px]">{r.prefix}…</div>
                <div className="text-muted">Created {when(r.created_at)}. {r.last_used_at ? `Last used ${when(r.last_used_at)}.` : "Not used yet."}</div>
              </div>
              {confirmId === r.id ? (
                <span className="flex items-center gap-2">
                  <button type="button" className="btn" disabled={busy} onClick={() => revoke(r.id)}>Revoke now</button>
                  <button type="button" className="text-sm text-muted hover:text-ink" onClick={() => setConfirmId(null)}>Cancel</button>
                </span>
              ) : (
                <button type="button" className="btn" disabled={busy} onClick={() => setConfirmId(r.id)}>Revoke</button>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
