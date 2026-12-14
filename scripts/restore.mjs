// Put a backup into a NEW, EMPTY database. It refuses one that already has users.
//   RESTORE_DB_URL=... BACKUP_KEY=... node scripts/restore.mjs              newest backup from storage
//   RESTORE_DB_URL=... BACKUP_KEY=... node scripts/restore.mjs <name|file>  one backup, or a local file
//   node scripts/restore.mjs --list
import { readFile } from "node:fs/promises";
import { restore } from "../src/lib/backup/db.ts";
import { dateOfName, decrypt } from "../src/lib/backup/format.ts";
import { connect } from "../src/lib/backup/run.ts";
import { targetFrom } from "../src/lib/backup/targets.ts";
import { migrate } from "../src/lib/migrate.ts";

const fail = (message) => {
  console.error(message);
  process.exit(1);
};
const arg = process.argv[2];
const target = targetFrom(process.env);
const names = async () => (await target.list()).filter((n) => dateOfName(n)).sort();

try {
  if (arg === "--list") {
    if (!target) fail("Set the storage settings first. See docs/backup.md.");
    console.log((await names()).join("\n") || "No backups found.");
    process.exit(0);
  }
  // A separate variable on purpose: the live database URL is never the restore target by accident.
  const url = process.env.RESTORE_DB_URL;
  if (!url) fail("Set RESTORE_DB_URL to the new, empty database.");

  let file = arg && !dateOfName(arg) ? await readFile(arg) : null;
  if (!file) {
    if (!target) fail("Set the storage settings first, or give a local backup file.");
    const name = arg ?? (await names()).at(-1);
    if (!name) fail("No backups found.");
    console.log(`Downloading ${name}`);
    file = await target.get(name);
  }
  const data = decrypt(file, process.env.BACKUP_KEY);

  // Create the tables first. migrate() reads SUPABASE_DB_URL.
  process.env.SUPABASE_DB_URL = url;
  const migrated = await migrate();
  if (migrated.error) fail(migrated.error);

  const client = await connect(url);
  try {
    const { at, counts } = await restore(client, data);
    for (const [table, rows] of Object.entries(counts)) console.log(`${String(rows).padStart(8)}  ${table}`);
    console.log(`Restored the backup taken at ${at}. All row counts match.`);
  } finally {
    await client.end();
  }
} catch (e) {
  fail(e instanceof Error ? e.message : String(e));
}
