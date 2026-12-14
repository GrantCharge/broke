// node src/lib/backup/backup.test.ts
import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import { receiptFile, toCsv, zip } from "./export.ts";
import { backupName, dateOfName, decrypt, encrypt, expired, isStale } from "./format.ts";
import { driveTarget, s3Target, sign, targetFrom } from "./targets.ts";

const KEY = "a-long-enough-test-passphrase";

// Encryption: comes back the same, and a wrong key or a changed byte fails.
const plain = Buffer.from("row data ก".repeat(50));
const locked = encrypt(plain, KEY);
assert.deepEqual(decrypt(locked, KEY), plain);
assert.ok(!locked.includes(Buffer.from("row data")));
assert.throws(() => decrypt(locked, "another-long-test-passphrase"), /wrong or the file is damaged/);
const changed = Buffer.from(locked);
changed[changed.length - 20] ^= 1;
assert.throws(() => decrypt(changed, KEY), /wrong or the file is damaged/);
assert.throws(() => decrypt(Buffer.from("hello"), KEY), /not a broke backup/);
assert.throws(() => encrypt(plain, "short"), /at least 20/);

// Keep 30 days. The newest always stays, and other files are left alone.
const now = new Date("2026-12-14T03:00:00Z");
const at = (daysAgo: number) => backupName(new Date(now.getTime() - daysAgo * 86_400_000));
assert.equal(dateOfName(at(0))?.toISOString(), "2026-12-14T03:00:00.000Z");
assert.deepEqual(expired([at(31), at(30), at(1), "notes.txt"], now), [at(31)]);
assert.deepEqual(expired([at(90)], now), []);
assert.equal(isStale(null, now), true);
assert.equal(isStale(new Date(now.getTime() - 47 * 3_600_000), now), false);
assert.equal(isStale(new Date(now.getTime() - 49 * 3_600_000), now), true);

// S3 signing against AWS's published example ("GET Bucket (List Objects)").
const signed = sign({
  method: "GET",
  url: new URL("https://examplebucket.s3.amazonaws.com/?max-keys=2&prefix=J"),
  body: Buffer.alloc(0),
  region: "us-east-1",
  keyId: "AKIAIOSFODNN7EXAMPLE",
  secret: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
  now: new Date("2013-05-24T00:00:00Z"),
});
assert.match(signed.authorization, /Signature=34b48302e7b5fa45bde8084f4b7868a86f0a534bc59db6670ed5711ef69dc6f7$/);

// S3 target: upload, list and delete use the right addresses.
const seen: string[] = [];
const s3 = s3Target(
  { BACKUP_S3_ENDPOINT: "https://s3.example.test/", BACKUP_S3_BUCKET: "b", BACKUP_S3_ACCESS_KEY_ID: "id", BACKUP_S3_SECRET_ACCESS_KEY: "secret" },
  (async (url: URL, init: RequestInit) => {
    seen.push(`${init.method} ${url}`);
    return new Response(`<ListBucketResult><Contents><Key>${at(1)}</Key></Contents></ListBucketResult>`);
  }) as typeof fetch,
);
await s3.put(at(0), plain);
assert.deepEqual(await s3.list(), [at(1)]);
await s3.remove(at(1));
assert.deepEqual(seen, [`PUT https://s3.example.test/b/${at(0)}`, "GET https://s3.example.test/b?list-type=2&prefix=broke-", `DELETE https://s3.example.test/b/${at(1)}`]);
await assert.rejects(s3Target({ BACKUP_S3_ENDPOINT: "https://s3.example.test", BACKUP_S3_BUCKET: "b" }, (async () => new Response("secret detail", { status: 403 })) as typeof fetch).list(), /^Error: Backup storage GET failed with status 403\.$/);

// Google Drive target: signs in, then uploads in two steps.
const drive: string[] = [];
await driveTarget(
  { GDRIVE_CLIENT_ID: "c", GDRIVE_CLIENT_SECRET: "s", GDRIVE_REFRESH_TOKEN: "r", GDRIVE_FOLDER_ID: "folder" },
  (async (url: string, init?: RequestInit) => {
    drive.push(`${init?.method ?? "GET"} ${url}`);
    if (url.includes("oauth2")) return Response.json({ access_token: "t" });
    if (url.includes("resumable")) return new Response("", { headers: { location: "https://upload.example.test/session" } });
    return Response.json({});
  }) as typeof fetch,
).put(at(0), plain);
assert.deepEqual(drive.map((d) => d.split("?")[0]), ["POST https://oauth2.googleapis.com/token", "POST https://www.googleapis.com/upload/drive/v3/files", "PUT https://upload.example.test/session"]);
assert.equal(targetFrom({}), null);
assert.equal(targetFrom({ BACKUP_S3_ENDPOINT: "x", BACKUP_S3_BUCKET: "b" }), null);

// CSV: quotes, commas, formulas as text, negative numbers untouched.
assert.equal(toCsv([]), "");
assert.equal(toCsv([{ name: 'a,"b"', amount: -12.5, tags: ["x"] }, { name: "=SUM(A1)", amount: "-3.10", tags: null }]), '﻿name,amount,tags\r\n"a,""b""",-12.5,"[""x""]"\r\n\'=SUM(A1),-3.10,\r\n');

// Zip: read the first entry back and check the end record.
const made = zip([{ name: "a.csv", data: plain }, { name: "receipts/b.png", data: Buffer.from([1, 2, 3]) }], now);
assert.equal(made.readUInt32LE(0), 0x04034b50);
assert.deepEqual(inflateRawSync(made.subarray(30 + 5, 30 + 5 + made.readUInt32LE(18))), plain);
assert.equal(made.readUInt32LE(made.length - 22), 0x06054b50);
assert.equal(made.readUInt16LE(made.length - 12), 2);

assert.deepEqual(receiptFile({ id: "x", media_type: "image/png", file_bytes: "\\x0102" }), { name: "receipts/x.png", data: Buffer.from([1, 2]) });
assert.equal(receiptFile({ id: "x", media_type: null, file_bytes: null }), null);

console.log("backup ok");
