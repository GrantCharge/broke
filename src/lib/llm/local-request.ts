// True when the caller is this machine. Ask broke's MCP server calls 127.0.0.1 directly.
// Do not use request.url. Next builds that from the address the process listens on: 0.0.0.0 when
// `next start` binds every interface, the placeholder host "n" when no hostname is set, or the
// public site when a startup sets the bind host from BROKE_ORIGIN. Any of those made this check
// fail and /api/agent/tools returned 403, including for the in-app assistant.
// The Host header is what the caller actually used. A reverse proxy also adds a public
// x-forwarded-for, so a spoofed Host from the internet does not count as local.
const LOOPBACK_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

function loopbackAddress(raw: string): boolean {
  let ip = raw.trim().toLowerCase();
  if (ip.startsWith("[") && ip.includes("]")) ip = ip.slice(1, ip.indexOf("]"));
  else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(ip)) ip = ip.slice(0, ip.lastIndexOf(":"));
  return ip === "127.0.0.1" || ip === "::1" || ip === "localhost" || ip === "::ffff:127.0.0.1";
}

export function isLocalRequest(request: Request): boolean {
  const host = request.headers.get("host") ?? "";
  if (!LOOPBACK_HOST.test(host)) return false;
  const fwd = request.headers.get("x-forwarded-for");
  if (!fwd) return true;
  const parts = fwd.split(",").map((s) => s.trim()).filter(Boolean);
  return parts.every(loopbackAddress);
}
