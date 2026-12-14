# broke

See where your money goes, get a plan for it, and ask your own AI about it. Your bank data stays in your own database.

Next.js 15, Supabase, Plaid. Free to run. AI uses the app you already pay for, with no API keys.

## About this fork

This is Grant Charge's fork of [nextwork-projects/broke](https://github.com/nextwork-projects/broke). It keeps every upstream rule: bank data stays private, no AI API keys, and row-level security on every table. These are the changes on top.

**Money and countries**
- **Two currencies.** Settings, "Also show totals in", sets a second currency. Home, Spending, Accounts, Budgets and Transactions show totals in both. Each transaction converts at the ECB rate for its own day.
- **Accounts in any currency.** A manual account or a statement import can use its own currency, for example a Thai bank account in THB.
- **Australian super statements.** Type in a fund's closing balance and before-tax contributions from the yearly statement. A new fund becomes a manual investment account in AUD. Contributions save under the statement's tax year.
- **No Basiq.** Basiq is a paid business service, so it is removed. In Australia, use statement import (CSV, OFX, QIF, PDF) or manual accounts.

**AI**
- **Command Code** is an AI provider. It works on your computer, and on an online copy through the helper. The helper writes a deny-all rule before each question, so Command Code cannot read files, write files, run commands or fetch pages.
- **Model picker.** The chat header and Settings show two menus: the AI app, then its model. Claude models show their number (Opus 5.5, Sonnet 5.5, Haiku 5.5, Fable 5.2).
- **Favourites.** Press the star on a model to add it to Favourites. Favourites show at the top of the model list.
- **The saved model wins.** Chat always uses the model saved in Settings, so a free model cannot change back to the paid router.
- **One dispatch module.** Every model call goes through `src/lib/llm/dispatch.ts`, with tests.
- **Outside assistant.** Settings can create a personal access token. A remote MCP client reads the same summaries as Ask broke. Tick Can add data on a token to let it add transactions, receipts and subscriptions. It still cannot edit or delete anything already there. Existing tokens stay read-only.

**App**
- **Installable.** broke is a web app you can add to your home screen (a PWA). It keeps only build files and icons offline, never your pages or bank data.
- **Menus stay on screen.** Dropdown menus move back inside the window, so the stars and the last options are not cut off.
- **Agent docs.** `AGENTS.md` holds the rules for AI coding apps. `docs/agents/` sets up the issue tracker, triage labels and domain docs.

### Install this fork

The install and update scripts use upstream by default. Set `BROKE_REPO` to use this fork:

```bash
curl -fsSL https://raw.githubusercontent.com/GrantCharge/broke/main/install.sh | BROKE_REPO=https://github.com/GrantCharge/broke.git sh
```

Start it with `BROKE_REPO=https://github.com/GrantCharge/broke.git broke`, or set `BROKE_NO_AUTO_UPDATE=1`, so a start does not pull upstream code.

### Self-hosting on a VPS

This fork also runs as a Docker Compose project on a VPS, behind Traefik with a Let's Encrypt certificate. The container uses the `node:22-bookworm` image. On start it fetches the commit in `BROKE_COMMIT`, runs `npm ci` and `npm run build`, then `next start`. To ship a new version, change `BROKE_COMMIT` to the new commit and deploy the project again. Secrets (`SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_DB_URL`) go in the project's environment, never in the compose file. Set `BROKE_HOSTED=1`, `BROKE_ORIGIN` to the site address, and `BROKE_NO_AUTO_UPDATE=1`.

Daily encrypted backups to an S3 bucket or Google Drive are off until you set them up: see [docs/backup.md](docs/backup.md).

### Outside assistant (MCP)

An assistant you run (for example Grok) can read your data over MCP, and can add data when you allow it. Reads are the same summary tools as Ask broke: rounded amounts and placeholder names. Full detail stays on a local model. If AI is off in Settings, the token is refused. Ask broke itself still cannot change your data.

A new token is read-only until you tick Can add data. That tick lets the token add transactions, receipts and subscriptions. It cannot edit or delete bank or synced rows. Tokens made before this stay read-only. The token list shows Read only or Can add data on each one.

1. Sign in on your site.
2. Open Settings, then AI assistant, then Outside assistant.
3. Name the token. Leave Can add data off for a read-only token, or tick it to allow adding.
4. Press Create. Copy the token. broke stores only a hash, and the token is not shown again.
5. In the assistant, set the MCP server to your site:

```text
URL: https://your-site.example/api/mcp
Header: Authorization: Bearer broke_...
```

Add tools, only when the token has Can add data. A read-only token is not shown these tools, and a call to one is refused.

- `add_transaction` files a manual purchase or refund on an Outside assistant account. Fields: `external_id`, `merchant`, `amount` (positive), `date`, and optionally `currency`, `category`, `note`, `direction` (`out` or `in`).
- `add_receipt` files a receipt. The same key fields, plus an optional `file` (PDF, JPEG, PNG or WebP, at most 1.5 MB, base64). If one transaction matches the merchant, amount and date, the receipt is attached and that transaction is not changed. Otherwise it is saved on its own under Transactions, Receipts to review, and is not counted as spending.
- `add_subscription` adds a subscription or bill, or confirms one that is already there without changing it. Fields: `external_id`, `merchant`, `amount` (home currency), `frequency` (`WEEKLY`, `BIWEEKLY`, `SEMI_MONTHLY`, `MONTHLY`, `QUARTERLY`, `ANNUALLY`), and optionally `currency`, `category`, `next_date`. Category Bills & utilities files a bill.

`external_id` is the email message id, or any id you choose. Sending the same id again does not create a second copy. If you remove the row, that id is not filed again. The reply is a result code and sometimes an id. It has no amounts or names.

Each added row is marked Added by outside assistant, with the token's name. On Transactions, delete the manual row to undo it. On a receipt, or on a subscription the assistant added, press Remove.

The client must send `Accept: application/json, text/event-stream` and `Content-Type: application/json`. That is the Streamable HTTP rule. Responses are JSON, so Traefik does not have to stream them. Traefik forwards the Authorization header. One server process allows 60 calls a minute per token. Bad tokens are slowed down. Each call is logged as token id, tool name, and time, for 30 days. The log has no amounts or names.

To ship this: set `BROKE_COMMIT` in `/docker/broke/docker-compose.yml` to the new commit and redeploy. On start, broke applies `supabase/migrations/0034_mcp_writes.sql` when `SUPABASE_DB_URL` is set. You can also run `npm run migrate` in the container. There is no new environment variable. Then create a token and tick Can add data. Tokens made earlier stay read-only.

Ask broke's own tools stay on this machine. They check the Host header, not the request URL. Next builds that URL from the address the process listens on, which is not localhost in Docker, and that used to return 403.

## Run it on your computer

The easiest way. Needs [Node.js](https://nodejs.org) and [git](https://git-scm.com/downloads). On Mac or Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/nextwork-projects/broke/main/install.sh | sh
```

This puts broke in `~/broke` and opens a setup page. Paste in your keys there, one step at a time:

1. **Supabase** (free): your database and sign-in.
2. **Plaid** (free for test banks): your bank connection.
3. **AI** (optional): broke finds Claude Code, Codex, Gemini CLI, opencode, Command Code or a local model on your computer. Or connect OpenRouter in one click.

To start it again: open a new Terminal window and type `broke`.

On Windows: `git clone https://github.com/nextwork-projects/broke`, then `npm run app` in that folder.

## Put it online

Use it from your phone, on a site only you own.

[![Deploy with Vercel](https://vercel.com/button)](https://vercel.com/new/clone?repository-url=https%3A%2F%2Fgithub.com%2Fnextwork-projects%2Fbroke&project-name=broke&repository-name=broke&env=NEXT_PUBLIC_SUPABASE_URL%2CNEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY%2CSUPABASE_SERVICE_ROLE_KEY%2CSUPABASE_DB_URL%2CPLAID_CLIENT_ID%2CPLAID_SECRET%2CPLAID_ENV&envDescription=Your+Supabase+project+and+Plaid+keys.+Only+your+copy+of+broke+sees+them.&envLink=https%3A%2F%2Fgithub.com%2Fnextwork-projects%2Fbroke%23put-it-online&envDefaults=%7B%22PLAID_ENV%22%3A%22sandbox%22%7D)

1. Create a free [Supabase](https://supabase.com/dashboard/new) project and get [Plaid keys](https://dashboard.plaid.com/developers/keys).
2. Press the button and paste them in. `SUPABASE_DB_URL` is under Supabase, Connect, Session pooler. broke creates its tables as it builds.
3. Open your new site. It shows one step to do in Supabase before your first sign-in.
4. Sign in once, then turn off "Allow new users to sign up" under Authentication, Sign In / Providers, so nobody else can use your copy.

**AI on an online copy:** connect OpenRouter in one click. Or, to use your Claude, opencode or Command Code plan, press **Connect my computer** on Connect your AI and run the command it gives you. Your AI login stays on your computer. AI answers while that command is running.

## Improve it

broke is yours to change. Open the folder and tell your AI app what you want:

```bash
cd ~/broke && claude
```

`AGENTS.md` tells it the privacy rules. Run `npm run dev` to see changes as they happen. On an online copy, `git push` publishes them.

**Get the latest broke:** it updates itself each time you start it (`broke`, or the install command), as long as you haven't changed its code. With your own changes, run `npm run update`. To turn auto-update off, start it with `BROKE_NO_AUTO_UPDATE=1`. On an online copy there's nothing to install: in your GitHub repo open Actions, Update broke, Run workflow, and Vercel rebuilds your site. Your changes stay either way.

If you make something others would want, send a pull request.

## Banks

**Banks in other countries (all optional, keys on the Setup page):** Plaid (US, Canada), Akahu (New Zealand), Enable Banking (UK, Europe), Belvo (Brazil). Each shows only for that country. Enable Banking and Belvo are built from their public docs and tested against stand-ins, so test against the vendor's sandbox before relying on them. Australia, Thailand and anywhere else: people import a CSV, OFX, QIF or PDF statement, or add a manual account in any currency.

In test mode, press **Use a test bank**, or pick any bank in Plaid Link with username `user_good` and password `pass_good`.

## How AI stays private

Every AI path goes through one gate. A cloud model gets a summary: rounded amounts, names replaced by tokens. Full detail goes only to a local model. You can turn AI off in Settings. Ask broke cannot change your data. An outside assistant can add data only with a token you marked Can add data, and it still cannot edit or delete what is already there.

## Scripts

- `npm run migrate`: apply database changes now. They also apply on start.
- `node --env-file=.env --env-file-if-exists=.env.local scripts/e2e-sandbox.mjs`: throwaway user, test bank, every page, user deleted.
- `node src/lib/<name>.test.ts`: unit checks, for example `node src/lib/llm/dispatch.test.ts` or `node src/lib/super-statement.test.ts`.

## Licence

MIT.
