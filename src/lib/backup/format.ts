// Backup file format and retention rules. Pure: no database, no network.
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

const MAGIC = Buffer.from("BRKB1");
const HEADER = MAGIC.length + 16 + 12; // magic, salt, iv
export const KEEP_DAYS = 30;
export const STALE_HOURS = 48;

const keyFrom = (passphrase: string, salt: Buffer) => scryptSync(passphrase, salt, 32);

export function checkPassphrase(passphrase: string | undefined): string {
  if (!passphrase || passphrase.length < 20) throw new Error("BACKUP_KEY must be at least 20 characters.");
  return passphrase;
}

// AES-256-GCM: a wrong key or a changed byte fails to open instead of giving bad data.
export function encrypt(plain: Buffer, passphrase: string): Buffer {
  const header = Buffer.concat([MAGIC, randomBytes(16), randomBytes(12)]);
  const cipher = createCipheriv("aes-256-gcm", keyFrom(checkPassphrase(passphrase), header.subarray(5, 21)), header.subarray(21));
  cipher.setAAD(header);
  return Buffer.concat([header, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

export function decrypt(file: Buffer, passphrase: string): Buffer {
  if (file.length < HEADER + 16 || !file.subarray(0, 5).equals(MAGIC)) throw new Error("This is not a broke backup file.");
  const header = file.subarray(0, HEADER);
  const decipher = createDecipheriv("aes-256-gcm", keyFrom(checkPassphrase(passphrase), header.subarray(5, 21)), header.subarray(21));
  decipher.setAAD(header);
  decipher.setAuthTag(file.subarray(file.length - 16));
  try {
    return Buffer.concat([decipher.update(file.subarray(HEADER, file.length - 16)), decipher.final()]);
  } catch {
    throw new Error("Could not open the backup. The BACKUP_KEY is wrong or the file is damaged.");
  }
}

export const backupName = (at: Date) => `broke-${at.toISOString().slice(0, 19).replace(/:/g, "-")}Z.bin`;

export function dateOfName(name: string): Date | null {
  const m = /^broke-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})Z\.bin$/.exec(name);
  return m ? new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`) : null;
}

// Names older than the keep window. The newest backup always stays, and files broke did not name are left alone.
export function expired(names: string[], now: Date, keepDays = KEEP_DAYS): string[] {
  const ours = names.filter((n) => dateOfName(n)).sort();
  return ours.slice(0, -1).filter((n) => now.getTime() - dateOfName(n)!.getTime() > keepDays * 86_400_000);
}

export const isStale = (lastGood: string | Date | null, now: Date) =>
  !lastGood || now.getTime() - new Date(lastGood).getTime() > STALE_HOURS * 3_600_000;
