// The restore test: fill a scratch database, back it up, restore into a second empty one, compare.
//   TEST_DB_URL="postgres://postgres:postgres@localhost:5432/postgres?sslmode=disable" node scripts/restore-test.mjs
// It creates and drops two databases, so it only runs against a Postgres on this machine.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dump, parse, restore } from "../src/lib/backup/db.ts";
import { decrypt, encrypt } from "../src/lib/backup/format.ts";
import { connect } from "../src/lib/backup/run.ts";
import { migrate } from "../src/lib/migrate.ts";

const admin = new URL(process.env.TEST_DB_URL ?? "");
if (!["localhost", "127.0.0.1"].includes(admin.hostname)) throw new Error("TEST_DB_URL must point at a Postgres on this machine.");
const urlFor = (name) => Object.assign(new URL(admin), { pathname: `/${name}` }).href;
const stub = await readFile(new URL("./ci-supabase-stub.sql", import.meta.url), "utf8");

async function freshDatabase(name) {
  const root = await connect(admin.href);
  await root.query(`drop database if exists ${name} with (force)`);
  await root.query(`create database ${name}`);
  await root.end();
  const client = await connect(urlFor(name));
  await client.query(stub);
  process.env.SUPABASE_DB_URL = urlFor(name);
  const r = await migrate();
  assert.equal(r.error, undefined, r.error);
  return client;
}

const USER = "00000000-0000-4000-8000-000000000001";
const PNG = Buffer.from("89504e470d0a1a0a0000000dff00", "hex");

const source = await freshDatabase("broke_backup_source");
const one = async (sql, values) => (await source.query(sql, values)).rows[0];
await source.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, 'restore@broke.test', $2)", [USER, { profile: { country: "AU", currency: "AUD" } }]);
await source.query("insert into auth.identities (user_id, provider) values ($1, 'email')", [USER]);
const category = (await one("select id from public.categories where user_id is null limit 1")).id;
const item = (await one("insert into public.plaid_items (user_id, plaid_item_id, access_token, institution_name) values ($1, 'item-1', 'secret', 'ธนาคาร') returning id", [USER])).id;
const account = (await one("insert into public.accounts (user_id, item_id, plaid_account_id, name, type, current_balance) values ($1, $2, 'acc-1', 'Everyday', 'depository', 123456789012.34) returning id", [USER, item])).id;
await source.query(
  `insert into public.transactions (user_id, account_id, plaid_transaction_id, date, amount, name, note, category_id, tags)
   select $1, $2, 'tx-' || n, date '2026-01-01' + (n % 300), n + 0.07, E'Coffee, "large"\\nline two', 'ก', $3, array['a', 'b c'] from generate_series(1, 450) n`,
  [USER, account, category],
);
await source.query("insert into public.budgets (user_id, category_id, amount) values ($1, $2, 500)", [USER, category]);
const token = (await one("insert into public.personal_access_tokens (user_id, name, token_hash, token_prefix) values ($1, 'Test', 'hash', 'broke_x') returning id", [USER])).id;
await source.query("insert into public.mcp_access_log (token_id, tool) values ($1, 'a'), ($1, 'b')", [token]);
await source.query("insert into public.receipts (user_id, external_id, merchant, amount, date, file_name, media_type, file_bytes, assistant_name) values ($1, 'r1', 'Cafe', 12.50, '2026-02-03', 'r.png', 'image/png', $2, 'Test')", [USER, PNG]);
await source.query("insert into public.people (user_id, role, name) values ($1, 'self', 'Test')", [USER]);

const key = "restore-test-key-not-a-real-one";
const taken = await dump(source);
const copy = await freshDatabase("broke_backup_restored");
const result = await restore(copy, decrypt(encrypt(taken.data, key), key));

assert.deepEqual(result.counts, taken.counts, "row counts");
assert.equal(result.counts["public.transactions"], 450);
assert.equal(result.counts["auth.users"], 1);
// Same rows, not only the same number of them.
const rowsOf = (data) => Object.fromEntries(parse(data).tables.map((t) => [`${t.s}.${t.t}`, [...t.rows].sort()]));
assert.deepEqual(rowsOf((await dump(copy)).data), rowsOf(taken.data), "row contents");
assert.deepEqual((await copy.query("select file_bytes from public.receipts")).rows[0].file_bytes, PNG);
// The identity counter moved past the restored ids, so new rows still insert.
await copy.query("insert into public.mcp_access_log (token_id, tool) values ($1, 'c')", [token]);
// A database that has users is never overwritten.
await assert.rejects(restore(copy, taken.data), /already has users/);

const total = Object.values(result.counts).reduce((a, b) => a + b, 0);
console.log(`restore test ok: ${Object.keys(result.counts).length} tables, ${total} rows match`);
await source.end();
await copy.end();
