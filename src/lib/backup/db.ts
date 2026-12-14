// Dump every row to one gzipped file, and put it back. Rows stay as the database's own JSON text,
// so numbers and bytes (receipt files) are never re-read by JavaScript and cannot lose precision.
import { gunzipSync, gzipSync } from "node:zlib";

export type Db = { query(sql: string, values?: unknown[]): Promise<{ rows: Record<string, unknown>[] }> };
type Table = { s: string; t: string };
export type Counts = Record<string, number>;

const id = (name: string) => `"${name.replace(/"/g, '""')}"`;
const full = ({ s, t }: Table) => `${id(s)}.${id(t)}`;

// All app tables, plus the sign-ins they belong to. schema_migrations is rebuilt by the migrations.
const TABLES = `select n.nspname as s, c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind = 'r' and ((n.nspname = 'public' and c.relname <> 'schema_migrations') or (n.nspname = 'auth' and c.relname in ('users', 'identities')))
  order by 1, 2`;

async function columns(db: Db, { s, t }: Table) {
  const r = await db.query(
    "select column_name, is_identity from information_schema.columns where table_schema = $1 and table_name = $2 and is_generated = 'NEVER' order by ordinal_position",
    [s, t],
  );
  return r.rows as { column_name: string; is_identity: string }[];
}

// ponytail: the whole dump is built in memory. Fine for one household; stream it if it passes a few hundred MB.
export async function dump(db: Db, at = new Date()): Promise<{ data: Buffer; counts: Counts }> {
  const counts: Counts = {};
  const out: Buffer[] = [Buffer.from(`${JSON.stringify({ broke: 1, at: at.toISOString() })}\n`)];
  await db.query("begin isolation level repeatable read read only"); // one moment in time across tables
  try {
    for (const table of (await db.query(TABLES)).rows as Table[]) {
      const cols = (await columns(db, table)).map((c) => c.column_name);
      const { rows } = await db.query(`select to_jsonb(x)::text as r from ${full(table)} x`);
      counts[`${table.s}.${table.t}`] = rows.length;
      out.push(Buffer.from(`${JSON.stringify({ s: table.s, t: table.t, columns: cols, rows: rows.length })}\n`));
      for (const row of rows) out.push(Buffer.from(`${row.r}\n`));
    }
    await db.query("commit");
  } catch (e) {
    await db.query("rollback");
    throw e;
  }
  return { data: gzipSync(Buffer.concat(out)), counts };
}

export function parse(data: Buffer) {
  const text = gunzipSync(data);
  let from = 0;
  const line = () => {
    const end = text.indexOf(10, from);
    if (end < 0) throw new Error("The backup file is cut short.");
    const s = text.toString("utf8", from, end);
    from = end + 1;
    return s;
  };
  const head = JSON.parse(line()) as { broke: number; at: string };
  if (head.broke !== 1) throw new Error("This backup is from a newer version of broke.");
  const tables: (Table & { columns: string[]; rows: string[] })[] = [];
  while (from < text.length) {
    const t = JSON.parse(line()) as Table & { columns: string[]; rows: number };
    tables.push({ s: t.s, t: t.t, columns: t.columns, rows: Array.from({ length: t.rows }, line) });
  }
  return { at: head.at, tables };
}

// Restore into an empty database that already has the migrations. It refuses one that has users,
// so it can never overwrite a live app. All or nothing, and row counts must match.
export async function restore(db: Db, data: Buffer): Promise<{ at: string; counts: Counts }> {
  const backup = parse(data);
  const counts: Counts = {};
  await db.query("begin");
  try {
    const users = (await db.query("select count(*)::int as n from auth.users")).rows[0].n as number;
    if (users) throw new Error("This database already has users. Restore into a new, empty one.");
    await db.query("set local session_replication_role = replica"); // no triggers or foreign-key order during the load
    const have = (await db.query(TABLES)).rows as Table[];
    const publicTables = have.filter((t) => t.s === "public");
    if (publicTables.length) await db.query(`truncate ${publicTables.map(full).join(", ")} restart identity`);
    for (const table of backup.tables) {
      const name = `${table.s}.${table.t}`;
      if (!have.some((t) => t.s === table.s && t.t === table.t)) {
        if (!table.rows.length) continue;
        throw new Error(`The database has no table ${name}. Run the migrations first.`);
      }
      const target = await columns(db, table);
      const names = new Set(target.map((c) => c.column_name));
      const missing = table.columns.filter((c) => !names.has(c));
      // Sign-in tables differ a little between Supabase versions; app tables must match exactly.
      if (table.s === "public" && missing.length && table.rows.length) throw new Error(`Table ${name} has no column ${missing[0]}. Run the migrations first.`);
      const cols = table.columns.filter((c) => names.has(c)).map(id).join(", ");
      for (let i = 0; i < table.rows.length; i += 200) {
        await db.query(
          `insert into ${full(table)} (${cols}) overriding system value select ${cols} from jsonb_populate_recordset(null::${full(table)}, $1::jsonb)`,
          [`[${table.rows.slice(i, i + 200).join(",")}]`],
        );
      }
      for (const c of target.filter((c) => c.is_identity === "YES")) {
        await db.query(`select setval(pg_get_serial_sequence($1, $2), coalesce(max(${id(c.column_name)}), 1), max(${id(c.column_name)}) is not null) from ${full(table)}`, [full(table), c.column_name]);
      }
      counts[name] = (await db.query(`select count(*)::int as n from ${full(table)}`)).rows[0].n as number;
      if (counts[name] !== table.rows.length) throw new Error(`Table ${name} has ${counts[name]} rows, the backup has ${table.rows.length}.`);
    }
    await db.query("commit");
  } catch (e) {
    await db.query("rollback");
    throw e;
  }
  return { at: backup.at, counts };
}
