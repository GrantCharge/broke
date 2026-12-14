// "Export all my data": CSV text and a small zip writer. Pure, so it can be tested without a database.
import { crc32, deflateRawSync } from "node:zlib";

type Row = Record<string, unknown>;

// An allow-list: a table or column that is not named here (or covered by "*") never leaves the server.
// Tables holding keys, tokens or assistant plumbing are left out entirely.
export const EXPORT_TABLES: { table: string; columns: string; order?: string }[] = [
  { table: "plaid_items", columns: "id, user_id, institution_name, institution_logo, institution_color, status, last_synced_at, created_at, error, provider" },
  { table: "accounts", columns: "*" },
  { table: "transactions", columns: "*" },
  { table: "recurring", columns: "*" },
  { table: "budgets", columns: "*", order: "category_id" },
  { table: "rules", columns: "*" },
  { table: "holdings", columns: "*" },
  { table: "investment_transactions", columns: "*" },
  { table: "plans", columns: "*" },
  { table: "plan_moves", columns: "*" },
  { table: "checkins", columns: "*" },
  { table: "people", columns: "*" },
  { table: "chat_threads", columns: "*" },
  { table: "chat_messages", columns: "*" },
  { table: "bookmarks", columns: "*" },
];

export function toCsv(rows: Row[]): string {
  if (!rows.length) return "";
  const columns = [...new Set(rows.flatMap((r) => Object.keys(r)))];
  const cell = (v: unknown) => {
    if (v === null || v === undefined) return "";
    let s = typeof v === "object" ? JSON.stringify(v) : String(v);
    // Excel runs text that starts like a formula. A merchant name must stay text. Numbers are left as they are.
    if (typeof v === "string" && /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  // The byte-order mark makes Excel read Thai text correctly.
  return `﻿${[columns, ...rows.map((r) => columns.map((c) => r[c]))].map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;
}

// ponytail: no zip64, so 65,535 files and 4 GB at most. Far above one household.
export function zip(files: { name: string; data: Buffer }[], at = new Date()): Buffer {
  const time = (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | (at.getUTCSeconds() >> 1);
  const date = ((at.getUTCFullYear() - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate();
  const body: Buffer[] = [];
  const index: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const name = Buffer.from(f.name);
    const packed = deflateRawSync(f.data);
    // version, flags (UTF-8 names), method (deflate), time, date, crc, sizes, name length, extra length
    const meta = Buffer.alloc(26);
    [20, 0x0800, 8, time, date].forEach((v, i) => meta.writeUInt16LE(v, i * 2));
    [crc32(f.data), packed.length, f.data.length].forEach((v, i) => meta.writeUInt32LE(v >>> 0, 10 + i * 4));
    meta.writeUInt16LE(name.length, 22);
    const local = Buffer.concat([Buffer.from([0x50, 0x4b, 3, 4]), meta, name, packed]);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    meta.copy(entry, 6);
    entry.writeUInt32LE(offset, 42);
    index.push(Buffer.concat([entry, name]));
    body.push(local);
    offset += local.length;
  }
  const directory = Buffer.concat(index);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, directory, end]);
}

const EXT: Record<string, string> = { "application/pdf": "pdf", "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };

// A receipt file as stored ("\\x89504e..."), named by its row id so no user text ends up in a path.
export function receiptFile(row: { id: unknown; media_type: unknown; file_bytes: unknown }) {
  if (typeof row.file_bytes !== "string" || !row.file_bytes.startsWith("\\x")) return null;
  return { name: `receipts/${row.id}.${EXT[String(row.media_type)] ?? "bin"}`, data: Buffer.from(row.file_bytes.slice(2), "hex") };
}
