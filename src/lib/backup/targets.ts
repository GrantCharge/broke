// Where backups go: any S3-compatible bucket, or Google Drive. Plain fetch, no SDK.
import { createHash, createHmac } from "node:crypto";

export type Target = {
  put(name: string, data: Buffer): Promise<void>;
  list(): Promise<string[]>;
  get(name: string): Promise<Buffer>;
  remove(name: string): Promise<void>;
};
type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

const hex = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => createHmac("sha256", key).update(data).digest();
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

async function ok(res: Response, what: string) {
  // The status only: an error body can echo request details into the log.
  if (!res.ok) throw new Error(`${what} failed with status ${res.status}.`);
  return res;
}

// AWS Signature Version 4, signing host, x-amz-content-sha256 and x-amz-date.
export function sign(o: { method: string; url: URL; body: Buffer; region: string; keyId: string; secret: string; now: Date }) {
  const date = o.now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = date.slice(0, 8);
  const bodyHash = hex(o.body);
  const query = [...o.url.searchParams].map(([k, v]) => `${enc(k)}=${enc(v)}`).sort().join("&");
  const signed = "host;x-amz-content-sha256;x-amz-date";
  const canonical = [o.method, o.url.pathname, query, `host:${o.url.host}`, `x-amz-content-sha256:${bodyHash}`, `x-amz-date:${date}`, "", signed, bodyHash].join("\n");
  const scope = `${day}/${o.region}/s3/aws4_request`;
  const key = hmac(hmac(hmac(hmac(`AWS4${o.secret}`, day), o.region), "s3"), "aws4_request");
  const signature = hmac(key, ["AWS4-HMAC-SHA256", date, scope, hex(canonical)].join("\n")).toString("hex");
  return {
    "x-amz-content-sha256": bodyHash,
    "x-amz-date": date,
    authorization: `AWS4-HMAC-SHA256 Credential=${o.keyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}`,
  };
}

export function s3Target(env: Env, fetcher: Fetch = fetch): Target {
  const endpoint = env.BACKUP_S3_ENDPOINT!.replace(/\/+$/, "");
  const call = async (method: string, path: string, body: Buffer = Buffer.alloc(0), query?: Record<string, string>) => {
    const url = new URL(`${endpoint}/${enc(env.BACKUP_S3_BUCKET!)}${path}`);
    for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
    // Send the query encoded the same way it was signed.
    url.search = [...url.searchParams].map(([k, v]) => `${enc(k)}=${enc(v)}`).join("&");
    const headers = sign({ method, url, body, region: env.BACKUP_S3_REGION || "auto", keyId: env.BACKUP_S3_ACCESS_KEY_ID!, secret: env.BACKUP_S3_SECRET_ACCESS_KEY!, now: new Date() });
    return ok(await fetcher(url, { method, headers, body: method === "PUT" ? new Uint8Array(body) : undefined }), `Backup storage ${method}`);
  };
  return {
    put: async (name, data) => void (await call("PUT", `/${enc(name)}`, data)),
    // ponytail: one page holds 1000 names; 30 nights of backups is far under that.
    list: async () => {
      const xml = await (await call("GET", "", undefined, { "list-type": "2", prefix: "broke-" })).text();
      return [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]);
    },
    get: async (name) => Buffer.from(await (await call("GET", `/${enc(name)}`)).arrayBuffer()),
    remove: async (name) => void (await call("DELETE", `/${enc(name)}`)),
  };
}

const DRIVE = "https://www.googleapis.com/drive/v3/files";

export function driveTarget(env: Env, fetcher: Fetch = fetch): Target {
  const auth = async () => {
    const res = await ok(
      await fetcher("https://oauth2.googleapis.com/token", {
        method: "POST",
        body: new URLSearchParams({ client_id: env.GDRIVE_CLIENT_ID!, client_secret: env.GDRIVE_CLIENT_SECRET!, refresh_token: env.GDRIVE_REFRESH_TOKEN!, grant_type: "refresh_token" }),
      }),
      "Google sign-in",
    );
    return { authorization: `Bearer ${(await res.json()).access_token}` };
  };
  const folder = env.GDRIVE_FOLDER_ID;
  const files = async (): Promise<{ id: string; name: string }[]> => {
    const q = `name contains 'broke-' and trashed = false${folder ? ` and '${folder.replace(/'/g, "")}' in parents` : ""}`;
    const res = await ok(await fetcher(`${DRIVE}?${new URLSearchParams({ q, fields: "files(id,name)", pageSize: "1000" })}`, { headers: await auth() }), "Google Drive list");
    return (await res.json()).files ?? [];
  };
  const idOf = async (name: string) => {
    const file = (await files()).find((f) => f.name === name);
    if (!file) throw new Error(`No backup called ${name} in Google Drive.`);
    return file.id;
  };
  return {
    // A resumable upload: the simple one stops at 5 MB.
    put: async (name, data) => {
      const headers = await auth();
      const start = await ok(
        await fetcher("https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable", {
          method: "POST",
          headers: { ...headers, "content-type": "application/json" },
          body: JSON.stringify({ name, ...(folder ? { parents: [folder] } : {}) }),
        }),
        "Google Drive upload",
      );
      await ok(await fetcher(start.headers.get("location")!, { method: "PUT", headers, body: new Uint8Array(data) }), "Google Drive upload");
    },
    list: async () => (await files()).map((f) => f.name),
    get: async (name) => Buffer.from(await (await ok(await fetcher(`${DRIVE}/${await idOf(name)}?alt=media`, { headers: await auth() }), "Google Drive download")).arrayBuffer()),
    remove: async (name) => void (await ok(await fetcher(`${DRIVE}/${await idOf(name)}`, { method: "DELETE", headers: await auth() }), "Google Drive delete")),
  };
}

// The target the server is set up for, or null when backups are off.
export function targetFrom(env: Env, fetcher: Fetch = fetch): Target | null {
  if (env.BACKUP_S3_ENDPOINT && env.BACKUP_S3_BUCKET && env.BACKUP_S3_ACCESS_KEY_ID && env.BACKUP_S3_SECRET_ACCESS_KEY) return s3Target(env, fetcher);
  if (env.GDRIVE_CLIENT_ID && env.GDRIVE_CLIENT_SECRET && env.GDRIVE_REFRESH_TOKEN) return driveTarget(env, fetcher);
  return null;
}
