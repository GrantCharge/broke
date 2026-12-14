// One backup: dump, encrypt, upload, drop old ones, record the result. And the nightly timer.
import pg from "pg";
import { dump } from "./db.ts";
import { backupName, checkPassphrase, encrypt, expired } from "./format.ts";
import { targetFrom } from "./targets.ts";

export const backupConfigured = (env: Record<string, string | undefined> = process.env) =>
  Boolean(env.BACKUP_KEY && env.SUPABASE_DB_URL && targetFrom(env));

export async function connect(url: string) {
  // Same TLS choice as migrate.ts: the Supabase pooler cert is not in Node's default list.
  const client = new pg.Client({ connectionString: url, ssl: /sslmode=/.test(url) ? undefined : { rejectUnauthorized: false }, connectionTimeoutMillis: 5000 });
  await client.connect();
  return client;
}

export type RunResult = { name: string; bytes: number; rows: number; removed: number } | { skipped: string };

// With minHours set, it does nothing when a good backup is newer than that.
export async function runBackup({ minHours = 0 } = {}): Promise<RunResult> {
  const env = process.env;
  const target = targetFrom(env);
  if (!target || !env.SUPABASE_DB_URL) throw new Error("Backups need SUPABASE_DB_URL, BACKUP_KEY and a storage target. See docs/backup.md.");
  const client = await connect(env.SUPABASE_DB_URL);
  try {
    // One backup at a time, even with two servers.
    if (!(await client.query("select pg_try_advisory_lock(7277369) as ok")).rows[0].ok) return { skipped: "Another backup is running." };
    if (minHours) {
      const last = (await client.query("select at from public.backup_runs where ok order by at desc limit 1")).rows[0]?.at as Date | undefined;
      if (last && Date.now() - last.getTime() < minHours * 3_600_000) return { skipped: "The last backup is recent." };
    }
    try {
      const key = checkPassphrase(env.BACKUP_KEY);
      const now = new Date();
      const { data, counts } = await dump(client, now);
      const file = encrypt(data, key);
      const name = backupName(now);
      await target.put(name, file);
      const rows = Object.values(counts).reduce((a, b) => a + b, 0);
      await client.query("insert into public.backup_runs (ok, bytes, row_count) values (true, $1, $2)", [file.length, rows]);
      // The upload is safe by now, so a failed cleanup must not mark the backup as failed.
      let removed = 0;
      try {
        for (const old of expired(await target.list(), now)) {
          await target.remove(old);
          removed++;
        }
      } catch (e) {
        console.error("[broke] backup cleanup:", e instanceof Error ? e.message : e);
      }
      return { name, bytes: file.length, rows, removed };
    } catch (e) {
      await client.query("insert into public.backup_runs (ok, error) values (false, $1)", [String(e instanceof Error ? e.message : e).slice(0, 300)]).catch(() => {});
      throw e;
    }
  } finally {
    await client.end().catch(() => {}); // ending the connection releases the lock
  }
}

// Checked every hour, so a restart or a failed night is made up without a cron job.
export function startBackups() {
  if (process.env.VERCEL || !backupConfigured()) return;
  const tick = () =>
    runBackup({ minHours: 23 })
      .then((r) => "name" in r && console.log(`[broke] backup saved: ${r.name} (${r.rows} rows)`))
      .catch((e) => console.error("[broke] backup:", e instanceof Error ? e.message : e));
  setTimeout(tick, 60_000).unref();
  setInterval(tick, 3_600_000).unref();
}
