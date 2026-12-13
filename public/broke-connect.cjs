// Connects your own AI app to your hosted copy of broke. Node only, no install. It asks your site for questions, runs them
// through Claude Code, opencode or Command Code with every tool off, in an empty folder, and sends back the text. Your AI login never
// leaves this computer. Usage: node broke-connect.cjs <your site> [one-time code]. Ctrl+C stops it.
const { spawn, execFile } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { homedir } = require("node:os");
const { join } = require("node:path");

const site = (process.argv[2] || "").replace(/\/$/, "");
const code = process.argv[3];
if (!/^https?:\/\//.test(site)) {
  console.error("Copy the command from Connect your AI in broke.");
  process.exit(1);
}
const HOME = join(homedir(), ".broke");
const FILE = join(HOME, "helper.json");
const WORK = join(HOME, "agent");
mkdirSync(WORK, { recursive: true });

// Only what the AI apps need to find their login. Drops API keys, which would switch them to API billing.
const env = { HOME: homedir(), PATH: process.env.PATH, LANG: process.env.LANG || "en_US.UTF-8" };
for (const k of ["USER", "LOGNAME", "TMPDIR", "SHELL"]) if (process.env[k]) env[k] = process.env[k];
const findBin = (name) => {
  const dirs = [...(process.env.PATH || "").split(":"), join(homedir(), ".local/bin"), "/opt/homebrew/bin", "/usr/local/bin", join(homedir(), ".npm-global/bin")];
  return dirs.map((d) => join(d, name)).find((p) => existsSync(p)) || null;
};
const OPENCODE_ENV = {
  ...env, XDG_CONFIG_HOME: join(HOME, "opencode-config"), OPENCODE_DISABLE_CLAUDE_CODE: "1", OPENCODE_DISABLE_EXTERNAL_SKILLS: "1", OPENCODE_DISABLE_PROJECT_CONFIG: "1",
  OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_DEFAULT_PLUGINS: "1", OPENCODE_CONFIG_CONTENT: JSON.stringify({ share: "disabled", autoupdate: false, mcp: {}, permission: { "*": "deny" } }),
};
const output = (bin, args, e) => new Promise((res) => execFile(bin, args, { env: e, timeout: 8000 }, (err, out) => res(err ? "" : String(out))));

async function findClis() {
  const clis = [];
  const claude = findBin("claude");
  if (claude && /"loggedIn":\s*true/.test(await output(claude, ["auth", "status"], env))) clis.push({ id: "claude" });
  const opencode = findBin("opencode");
  const models = opencode ? (await output(opencode, ["models"], OPENCODE_ENV)).split("\n").map((s) => s.trim()).filter(Boolean) : [];
  if (models.length) clis.push({ id: "opencode", models });
  const cmd = findBin("command-code");
  if (cmd) {
    let st = {};
    try { st = JSON.parse(await output(cmd, ["status", "--json"], env)); } catch {}
    if (st.authenticated) clis.push({ id: "commandcode", models: [...new Set([st.model, ...commandCodeModels(await output(cmd, ["--list-models"], env))].filter(Boolean))] });
  }
  return clis;
}

// `--list-models` prints "id  description" rows under section titles. "Decision models" give odds, not answers.
function commandCodeModels(out) {
  const ids = [];
  for (const line of out.split("\n")) {
    if (/^\s*Decision models/i.test(line)) break;
    const m = /^\s*([a-z0-9][\w.:/-]*[a-z0-9])\s{2,}\S/.exec(line);
    if (m) ids.push(m[1]);
  }
  return ids;
}

const safeModel = (m) => (typeof m === "string" && /^[\w][\w.:/-]*$/.test(m) ? m : null);

// Pictures on this question only. Same checks as src/lib/pictures.ts. Never logged.
function cleanImages(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const i of raw) {
    if (!i || typeof i.mime !== "string" || typeof i.data !== "string") continue;
    if (!/^image\/(png|jpeg|webp|gif)$/.test(i.mime)) continue;
    if (i.data.length > 2_000_000 || i.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(i.data)) continue;
    out.push({ mime: i.mime, data: i.data });
    if (out.length === 4) break;
  }
  return out;
}

const IMAGE_EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };

// 0600 files for a CLI that takes paths. Removed when the question ends.
function writeImages(images) {
  if (!images.length) return { paths: [], cleanup() {} };
  const dir = join(WORK, "uploads", randomUUID());
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const paths = images.map((i, n) => {
    const file = join(dir, `image-${n + 1}.${IMAGE_EXT[i.mime] || "img"}`);
    writeFileSync(file, Buffer.from(i.data, "base64"), { mode: 0o600 });
    return file;
  });
  return { paths, cleanup() { rmSync(dir, { recursive: true, force: true }); } };
}

function claudeImageInput(text, images) {
  return JSON.stringify({
    type: "user",
    message: {
      role: "user",
      content: [
        { type: "text", text },
        ...images.map((i) => ({ type: "image", source: { type: "base64", media_type: i.mime, data: i.data } })),
      ],
    },
  }) + "\n";
}

// Runs one question. onText gets the answer as it comes. Resolves true if there was an answer.
// Tools stay off. A picture goes in on stdin as a stream-json message, not as a file the model can be told to open.
function runClaude(job, onText, stop) {
  const model = safeModel(job.model);
  const images = cleanImages(job.images);
  const locked = ["--no-session-persistence", "--restricted", "--tools", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--permission-mode", "dontAsk", ...(model ? ["--model", model] : [])];
  const args = images.length
    ? ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages", ...locked]
    : ["-p", "--output-format", "text", ...locked];
  const child = spawn(findBin("claude"), args, { cwd: WORK, env, stdio: ["pipe", "pipe", "ignore"] });
  stop(() => child.kill());
  child.stdin.end(images.length ? claudeImageInput(job.prompt, images) : job.prompt);
  let wrote = false;
  let buf = "";
  child.stdout.on("data", (d) => {
    if (!images.length) { wrote = true; onText(d.toString()); return; }
    buf += d.toString();
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      let ev = null;
      try { ev = JSON.parse(buf.slice(0, nl)); } catch {}
      buf = buf.slice(nl + 1);
      const e = ev?.type === "stream_event" ? ev.event : null;
      if (e?.type === "content_block_delta" && e.delta?.type === "text_delta" && e.delta.text) { wrote = true; onText(e.delta.text); }
    }
  });
  return new Promise((res) => child.on("close", (c) => res(wrote && c === 0)));
}

function runOpencode(job, onText, stop) {
  const model = safeModel(job.model);
  if (!model) return Promise.resolve(false);
  const files = writeImages(cleanImages(job.images));
  const child = spawn(findBin("opencode"), ["run", job.prompt, "--format", "json", "--print-logs", "--log-level", "ERROR", "-m", model, ...files.paths.flatMap((p) => ["-f", p])], { cwd: WORK, env: OPENCODE_ENV, stdio: ["ignore", "pipe", "pipe"] });
  stop(() => { files.cleanup(); child.kill(); });
  let wrote = false, buf = "";
  // A rate limit or sign-in error: opencode would wait forever, so stop it and say why.
  child.stderr.on("data", (d) => {
    const t = d.toString();
    if (!/level=ERROR/.test(t)) return;
    if (!wrote && /usage limit|rate limit|429/i.test(t)) { onText(`${model} hit its usage limit. Pick another model or try again later.`); wrote = true; }
    child.kill();
  });
  child.stdout.on("data", (d) => {
    buf += d.toString();
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      let ev = null;
      try { ev = JSON.parse(buf.slice(0, nl)); } catch {}
      buf = buf.slice(nl + 1);
      if (ev?.type === "text" && ev.part?.text) { onText((wrote ? "\n\n" : "") + ev.part.text); wrote = true; }
      if (ev?.type === "step_finish" && ev.part?.reason !== "tool-calls") child.kill(); // opencode doesn't exit by itself
    }
  });
  return new Promise((res) => child.on("close", () => { files.cleanup(); res(wrote); }));
}

// Command Code has no flag to switch its tools off. So before each question the helper writes a rule that denies every
// tool in the empty folder it runs in. A deny rule beats any allow rule, in every mode. --safe-mode and --no-skills stop
// mods and skills from loading, and dont-ask refuses anything the rules don't allow instead of asking.
function runCommandCode(job, onText, stop) {
  const model = safeModel(job.model);
  mkdirSync(join(WORK, ".commandcode"), { recursive: true });
  writeFileSync(join(WORK, ".commandcode", "settings.json"), JSON.stringify({ permissions: { deny: ["*"] } }));
  const args = ["-p", job.prompt, "--output-format", "json", "--no-session", "--safe-mode", "--no-skills", "--max-turns", "3", "--skip-onboarding", "--no-auto-update", "--permission-mode", "dont-ask", ...(model ? ["-m", model] : [])];
  const child = spawn(findBin("command-code"), args, { cwd: WORK, env, stdio: ["ignore", "pipe", "ignore"] });
  stop(() => child.kill());
  let wrote = false, final = "", failed = "", buf = "";
  child.stdout.on("data", (d) => {
    buf += d.toString();
    let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      let ev = null;
      try { ev = JSON.parse(buf.slice(0, nl)); } catch {}
      buf = buf.slice(nl + 1);
      if (ev?.type === "event" && ev.event?.type === "text_delta" && ev.event.delta) { onText(ev.event.delta); wrote = true; }
      if (ev?.type === "result") { if (ev.subtype === "success") final = ev.finalText || ""; else failed = JSON.stringify(ev); }
    }
  });
  return new Promise((res) => child.on("close", () => {
    if (!wrote && final) { onText(final); wrote = true; }
    if (!wrote && /usage limit|rate limit|credits|429/i.test(failed)) { onText("Command Code hit its usage limit. Pick another model or try again later."); wrote = true; }
    res(wrote);
  }));
}

async function main() {
  let token = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8"))[site] : null;
  if (code) {
    const res = await fetch(`${site}/api/ai/helper/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
    if (!res.ok) { console.error(await res.text()); process.exit(1); }
    token = (await res.json()).token;
    const saved = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : {};
    writeFileSync(FILE, JSON.stringify({ ...saved, [site]: token }), { mode: 0o600 });
    chmodSync(FILE, 0o600);
  }
  if (!token) { console.error("Copy the command from Connect your AI in broke."); process.exit(1); }
  const clis = await findClis();
  if (!clis.length) { console.error("No signed-in AI app found. Install Claude Code and run `claude` once, install opencode, or run `command-code login`, then run this again."); process.exit(1); }
  console.log(`Connected to ${site} with ${clis.map((c) => c.id).join(", ")}. Leave this open. Press Ctrl+C to stop.`);

  const post = (path, body) => fetch(`${site}/api/ai/helper/${path}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
  for (;;) {
    let job = null;
    try {
      const res = await post("poll", { clis, pictures: true });
      if (res.status === 403) { console.error("This helper was replaced. Get a new command from Connect your AI."); process.exit(1); }
      if (res.ok) job = (await res.json()).job;
    } catch { /* offline for a moment: try again */ }
    if (!job) { await new Promise((r) => setTimeout(r, 2000)); continue; }
    if (!clis.some((c) => c.id === job.provider)) { await post("answer", { id: job.id, status: "failed" }); continue; }

    // Send the answer in small batches, in order. A 410 means the person left, so stop the AI app.
    let pending = "", kill = () => {}, gone = false;
    const flush = async () => {
      if (!pending) return;
      const text = pending;
      pending = "";
      const res = await post("answer", { id: job.id, text }).catch(() => null);
      if (res?.status === 410) { gone = true; kill(); }
    };
    let sending = Promise.resolve();
    const timer = setInterval(() => { sending = sending.then(flush); }, 500);
    const run = job.provider === "claude" ? runClaude : job.provider === "commandcode" ? runCommandCode : runOpencode;
    const tooLong = setTimeout(() => kill(), 270_000); // the site gives up at 280 s
    const ok = await run(job, (t) => { pending += t; }, (k) => { kill = k; });
    clearTimeout(tooLong);
    clearInterval(timer);
    await sending;
    await flush();
    if (!gone) await post("answer", { id: job.id, status: ok ? "done" : "failed" }).catch(() => {});
  }
}
main().catch((e) => { console.error(e.message); process.exit(1); });
