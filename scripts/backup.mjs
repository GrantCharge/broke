// Take a backup now. Usage: npm run backup (settings in docs/backup.md)
import { backupConfigured, runBackup } from "../src/lib/backup/run.ts";

if (!backupConfigured()) {
  console.error("Backups are off. Set SUPABASE_DB_URL, BACKUP_KEY and a storage target. See docs/backup.md.");
  process.exit(1);
}
try {
  const r = await runBackup();
  console.log("skipped" in r ? r.skipped : `Saved ${r.name}: ${r.rows} rows, ${r.bytes} bytes. Removed ${r.removed} old backups.`);
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
