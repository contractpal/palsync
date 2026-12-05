# palsync

**One command to edit your CloudPiston PalBuilder pal with an AI coding agent.**

palsync logs you into CloudPiston, pulls your pal to disk, **locks it**, injects PalBuilder coding
skills, and opens **Claude Code** (or Codex / Pi / OpenCode) already wired to push and pull through
an MCP server. You talk to the agent; it writes valid PalBuilder code and syncs your changes — with
auto-locking and drift protection so you never silently clobber someone else's work.

- 🔐 **Login once** — credentials in your OS keychain (macOS Keychain / Windows Credential Manager / Linux Secret Service), never in env vars, config, or git.
- ⬇️ **Pull + lock automatically** — the lock releases on exit or idle, and is reclaimed after a crash.
- 🧠 **PalBuilder skills auto-injected** — the agent writes correct `c:` tags, fragments, and workflows.
- ⬆️ **Push from the conversation** — validation runs first; a drift guard refuses to overwrite newer server changes.
- 🤖 **Any agent, any model** — Claude Code, Codex, Pi, OpenCode, or any MCP client; runs headless for autonomous agents (see [HEADLESS.md](./HEADLESS.md)).
- 🖥️ **Cross-platform** — macOS, Windows, Linux.

> palsync is a **substrate, not an agent runtime**: it gives any agent correct PalBuilder behavior
> and safe sync. You pick the runtime and the model.

## Quick start

**Prerequisites:** [Node.js 18+](https://nodejs.org/) and a CloudPiston login. Claude Code is
auto-installed on a yes/no prompt if missing.

```sh
npm install -g https://codeload.github.com/contractpal/palsync/tar.gz/refs/heads/main --ignore-scripts --include=optional
node "$(npm root -g)/palsync/src/install/playwrightChromium.js"   # fetch Chromium (screenshots/exercise)
```

<details>
<summary>On Windows Command Prompt (cmd.exe)? Use this second line instead</summary>

```cmd
for /f %i in ('npm root -g') do node "%i\palsync\src\install\playwrightChromium.js"
```
</details>

Then run it:

```sh
palsync
```

**First run** (no history yet) walks the full wizard:

1. **Pick your cloud** (or enter a custom URL).
2. **Log in** — saved to your OS keychain; next run skips the prompt.
3. **Pick your pal** — profile → group → pal.
4. **Pick a workspace folder** — the default is `~/PalBuilder/<pal-name>`; press Enter to accept it
   or type any other folder (absolute, relative, `~`, spaces all fine). It is the *exact* folder
   the pal is stored in — not a parent.
5. palsync **pulls + locks** the pal, injects the skills, and **opens the agent** in the workspace.

**Every run after that** starts with the pals you actually work on:

```
$ palsync

┌  Select a Pal
│  > Audithelm-V1        ~/projects/Audithelm-V1
│    MacroWeek           ~/PalBuilder/MacroWeek
│    Open another Pal…
│    Change workspace directory…
└
```

Choosing one authenticates with your saved keychain credential, re-checks that pal on the server,
reuses the folder and agent you chose last time, and runs the same safe setup. No cloud, profile,
group, pal, agent, or directory questions — and the menu itself makes **no server calls at all**,
so it appears instantly. The list is capped at five pals, most recently opened first, then by how
often you open them; history is stored in `~/.palsync/config.json` (never a password or token —
credentials stay in your OS keychain, and an entry is added only after a launch actually succeeds).
A programmatic caller with no terminal gets a clear error instead of a prompt it cannot answer.

The menu always shows **Open another Pal…**, which runs the original wizard (including creating a
new pal), and **Change workspace directory…** to re-point a remembered folder. Selecting a recent
pal never skips authentication: if the cached credential is gone or rejected, the normal login
prompt runs first, and signing in as a different account hands you to the full pal list rather than
opening the remembered one.

Now just talk to the agent. Ask for a change, then say *"push it."*

**Updating:**

```sh
palsync upgrade          # reinstall from the latest commit (no-op if current)
palsync upgrade --check  # report whether an update exists
palsync --version        # confirm the build
```

Install trouble? See [Troubleshooting](#troubleshooting).

The setup wizard also asks which coding agent to launch — Claude Code (default), Codex, Pi,
OpenCode, Gemini CLI, Cursor, GitHub Copilot CLI, or Google Antigravity (`agy`). You can skip the question with `--agent <name>`; that choice is remembered per pal, so a
recent launch opens the agent you used last time. Only the chosen agent's prerequisites are checked
— picking Pi or Codex never asks you to install Claude Code. A workspace carries files for exactly
one agent at a time; switching agents swaps the palsync-owned files cleanly (your own notes in
`CLAUDE.md`/`AGENTS.md` survive).

| Flag | What it does |
|------|--------------|
| `--version`, `-v` | Print the build version and exit. |
| `--agent <name>` | Coding agent: `claude` (default), `codex`, `pi`, `opencode`, `gemini`, `cursor`, `copilot`, or `antigravity`. Overrides the remembered agent. |
| `--dir <path>` | Use this exact folder as the workspace for **this session only** — the remembered folder is left unchanged (same path meaning as `palsync setup --dir`). |
| `--eval [spec]` | Benchmark-harness mode (non-interactive eval runs). |
| `--help`, `-h` | Usage help. |

## What the agent can do (MCP tools)

The agent calls these for you — you never run them by hand:

| Tool | What it does |
|------|--------------|
| `pal_validate` | Offline code check — PalBuilder breakers + cross-file contract mismatches, with file:line and the exact fix. Runs automatically inside `pal_push`. |
| `pal_push` | Validate, then push. Refuses if the server advanced since your last pull (drift) unless forced. |
| `pal_pull` | Sync from the server. Preserves new un-pushed local files; refuses (naming files) rather than overwrite un-pushed edits. |
| `pal_merge` | 3-way merge of local + server changes. Keeps both where they don't collide; conflicts stay yours with theirs saved as `<file>.server`. |
| `pal_test` | The server's own fresh workflow compile check (the save API's result is cached and can lie). Browser preview is opt-in (`preview:true`) for human review only. |
| `pal_testing` | Toggle automated runtime/self-tests for the session (validation stays on). |
| `pal_tunnel_test` | Call a tunnel workflow as a real web service and return its JSON; short-lived credentials minted and refreshed automatically. |
| `pal_debug` | Retrieve server-side `c.debug(...)` output. Debugs are also attached automatically to tunnel/fetch/preview/screenshot results. |
| `pal_preview` | Render the pal back to the agent — server-rendered HTML for web pals; `open:true` only at a human-review stop. |
| `pal_fetch` | Fetch a rendered page/endpoint for the agent to read. |
| `pal_screenshot` | Screenshot the rendered pal (Chromium) so the agent can see its own UI. |
| `pal_exercise` | Drive the rendered pal in a browser to exercise a user flow. |
| `pal_context` | Load focused PalSync contract sections on demand for sync, file-creation, and dataset work. |
| `pal_seo_audit` | On-page SEO audit of a web pal — title/description, canonical, `og:` tags, JSON-LD validity, heading order, `lang`, image dimensions, thin content, img alt, … Every finding carries the exact fix. It also runs Google Lighthouse (`npx -y lighthouse@13`, headless local Chrome) on each page that returns HTTP 200 on the test instance. It shows the category scores (0-100) and the failed audits (at most 3 items each), and writes the full JSON and HTML reports to `.palsync/lighthouse/` (the test-instance session cookie is redacted from both; note that Lighthouse sends that cookie header to every origin the page loads). Lighthouse is advisory: its findings are warnings only and never change errors, exit codes, or push gates. If npx or Chrome is missing, the run fails, or a page takes more than 120 s, the page shows `lighthouse: { skipped: true, reason }`. Pass `lighthouse: false` to skip it. |
| `pal_seo_check` | Offline SEO checks on local source, no push needed: `lint` (title/description, H1, heading skips, img alt, canonicals, internal links), `schema` (JSON-LD fields for Organization, SoftwareApplication, FAQPage, BreadcrumbList), `drift` (`snapshot`/`diff` against `.palsync/seo-baseline.json`), `agentic` (robots.txt AI search vs training crawlers, `llms.txt`, 404 handling). `${...}` values are reported as dynamic, not checked. |
| `audithelm_*` | AuditHelm bridge (only listed when AuditHelm is configured, see below): `clients`, `triage`, `striking_distance`, `crawl_pages`, `dataforseo`, `keyword_metrics`, `keyword_ideas`, `update_finding`, `recheck`, `link_checks`, `page_facts`, `requirements`. |
| `pal_sync_datasets` | Create/update dataset tables from `pal.json`. Never deletes data by default; destructive `recreate` requires an exact typed confirmation. |
| `pal_data_set` | Create/update a pal-level Data map (`pal.getData("name")`) in `pal.json` — full replace of that name's key/value set. Local edit only; `pal_push` to send it. |
| `pal_data_delete` | Delete a pal-level Data map by name from `pal.json`. Local edit only; `pal_push` to send the removal. |
| `pal_datalist_set` | Create/update a pal-level DataList (`pal.getDataList("name")`) in `pal.json` — full replace of that name's columns and rows. Local edit only; `pal_push` to send it. |
| `pal_datalist_delete` | Delete a pal-level DataList by name from `pal.json`. Local edit only; `pal_push` to send the removal. |
| `pal_capture_baseline` | Explicitly capture/refresh the approved regression snapshot after operator approval of the exact Pal GUID and server revision; never runs on push. |
| `pal_regression` | Compare the approved `baseline/baseline.json` regression snapshot; never captures it. |
| `pal_goal_lint` | Lint a `GOAL.md` for the goal-to-ship workflow. |
| `pal_status` | Server drift + un-pushed local changes + lock holder. |
| `pal_diff` | Read-only compare of your tracked files with the server (default), a pre-pull snapshot (`pal_pull` with `snapshot:true` makes one), or the last-pull baseline. `path` adds line changes for one file. Never writes the workspace or takes the lock. |
| `pal_lock` / `pal_unlock` | Acquire / release the pal lock. Auto-reclaims your own stale lock; never breaks another user's. |

## Headless CLI (no MCP server, no agent)

The same sync engine is available directly — it reads `.palsync.json` from the workspace and
authenticates from your OS keychain. Full reference and autonomous-agent setups:
**[HEADLESS.md](./HEADLESS.md)**.

### One-time-code (OTP) accounts

If an account requires a one-time code, mark it: `palsync login --otp` (terminal), or tick **Requires OTP**
on the account's entry in Chip's *Manage clouds* (add the same URL once per account, each with its own
username — one account can use OTP while another on the same URL doesn't). The code is asked for in the
console as `OTP Code Required:` — in a Chip tab before the agent starts, and by the agent itself (via the
`pal_otp_login` tool) when a session later expires, which palsync learns from the server's 402. The session
is stored in the OS keychain keyed by cloud + account, so every pal and enterprise on that server, and
both palsync and Chip, share it. It renews on use and expires after about an hour idle. Nothing ever
retries with the password alone or with more than two wrong codes, because that can lock the account.

```sh
palsync validate        # offline code check — no login needed
palsync push            # validate, then push; releases the lock (--keep-lock to hold)
palsync pull            # sync from server (refuses to overwrite un-pushed edits; --force overrides)
palsync merge           # 3-way merge local + server changes
palsync status          # server drift + un-pushed changes + lock holder
palsync status --json   # same, as one JSON object for scripts (with a generatedAt ISO timestamp)
palsync test            # server-side workflow validation (--preview for human review)
palsync preview         # render the pal (web: prints HTML; console: interactive terminal)
palsync open            # open the rendered pal in a real browser
palsync fetch           # fetch a rendered page/endpoint
palsync screenshot      # screenshot the rendered pal
palsync exercise        # drive a user flow in a browser
palsync seo-audit       # on-page SEO audit + advisory Lighthouse of a web pal (also: palsync seo audit; --no-lighthouse skips Lighthouse; --json prints the result as JSON)
palsync seo lint|schema|agentic [--json]          # offline SEO checks on local source
palsync seo drift --snapshot|--diff [--json]      # SEO baseline snapshot / diff
palsync audithelm login|logout|link|status|clients|triage|striking-distance|crawl-pages|dataforseo|keyword-metrics|keyword-ideas|update-finding|recheck|link-checks|page-facts|requirements [--json]
palsync sync-datasets   # provision dataset tables from pal.json (safe by default)
palsync regression      # compare an approved regression baseline
palsync regression capture --revision '<server marker>' --approval 'CAPTURE <pal-guid> @ <server marker>'  # explicit capture
palsync goal-lint       # lint GOAL.md acceptance checks and exercise scripts
palsync settings        # set verification and final-review preferences
palsync verify          # explain the offline verification plan for local changes
palsync completion check # offline goal-check / reasoned-handoff gate
palsync hooks check      # Claude Code hook-settings health (offline)
palsync hooks repair     # migrate legacy hook entries / install missing ones (offline)
palsync stats           # the one session report: model usage, tool footprint, context (offline; see below)
palsync setup           # non-interactive workspace creation
palsync upgrade         # self-update from the latest commit
```

All workspace commands take `--dir <workspace>` (default: current directory). Semantics are
identical to the MCP tools — same drift guards, same preserve-on-pull. Pi users do not register an
MCP server manually: its native extension privately spawns `palsync-mcp` and activates tools
lazily in the prompt.

### AuditHelm bridge

`palsync audithelm …` and the `audithelm_*` MCP tools call the AuditHelm console web service.
The MCP tools are registered only when AuditHelm is configured, so other sessions pay no tool
bytes. If the MCP server starts without the config, it checks again after each tool call and adds
the `audithelm_*` tools once the config is present (the client gets `tools/list_changed`).

No `.env` file is needed. Save the login once in the OS keychain, then link each site's workspace:

```bash
palsync audithelm login --api-key-file ~/ahk.txt   # or no flag: hidden prompt for the ahk_ key
palsync audithelm login --api-key-file ~/ahk.txt --user-file ~/u.txt --pass-file ~/p.txt [--endpoint <url>]
palsync audithelm logout                           # remove the saved values
palsync audithelm link --domain www.example.com    # match a client by host (ignores www. and case)
palsync audithelm link 42                          # or link a clientId directly
palsync audithelm status [--json]                  # configured?, source of each value, endpoint, linked clientId
palsync audithelm triage                           # clientId is optional: the linked one is used
```

Secrets come only from files or the hidden prompt, never from command-line values, and are never
printed. `link` writes `.palsync/audithelm.json` (`{clientId, host}`) in the workspace (`--dir`
or the current directory; for MCP, `PALSYNC_WORKSPACE`). With `--domain`, zero or several matches
exit non-zero and list the candidates. `clientId` is optional in every CLI subcommand and
`audithelm_*` tool that takes one; with no clientId and no link, the result is `invalid_input`
naming `palsync audithelm link`. `status` reports where each value comes from (`env`,
`keychain`, `palsync-login`, `default`, or `missing`), never the value.

Each value resolves in this order: environment variable, then the saved keychain login, then (for
user/pass only, when neither is saved) the workspace's palsync CloudPiston login (`.palsync.json`
username and its stored password). A keychain with no backend (headless Linux) counts as nothing
saved. The environment variables are:

| Variable | Meaning |
|---|---|
| `AUDITHELM_ENDPOINT` | Optional. Web service URL; defaults to `https://secure.cloudpiston.com/cpservice/PAL-SE-1A2241C6B27-7F29B6DB`. |
| `AUDITHELM_CP_USER` | CloudPiston web service HTTP Basic Auth username. |
| `AUDITHELM_CP_PASS` | CloudPiston web service HTTP Basic Auth password. |
| `AUDITHELM_API_KEY` | AuditHelm workspace API key (`ahk_…`, Settings › Integrations), sent in the JSON body. |

Errors come back as structured codes: `invalid_api_key`, `unknown_action`, `not_found`,
`check_already_running` (`recheck` reports that last one as `state: "already_running"`, not a
failure), `keyword_cap`, `bad_keyword`, `bad_mode`, `bad_domain`, `seed_cap`, `bad_location`,
`spend_cap_client`, `spend_cap_workspace`, `provider_error` (keyword tools), plus local
`not_configured`, `auth_failed`, `invalid_input`, `network_error`, `bad_response`.
`striking-distance` groups queries
by the exact ranking page URL when AuditHelm returns its paired query-page sample (`queryPages`, top
100 rows; `groupedByPage: true`). Older snapshots and CSV imports have no pairs, so it ranks the
separate top-25 query and page samples instead (`groupedByPage: false`).

`keyword-metrics` asks AuditHelm for Google Ads search volume and keyword difficulty:
`palsync audithelm keyword-metrics [clientId] <keyword...> [--location <name|code>] [--language <lang>] [--refresh]`.
Each argument is one keyword, so a comma stays part of the keyword. The location defaults to the
client's Maps state; `searchVolume: null` means Google has no or low data and is never 0. Difficulty
is country-level. Rows are cached for 30 days (`fromCache`, cost 0), and a per-client monthly cap
($2 by default, `clients.keywordMetricsMonthlyCapUsd`) plus the workspace DataForSEO cap limit spend.

`keyword-ideas` asks AuditHelm for new keyword ideas with real Google search volume:
`palsync audithelm keyword-ideas [clientId] --mode <seeds|site|competitor_ranked|gap> [seed...] [--domain <host>] [--competitor <host>] [--location <name|code>] [--language <lang>] [--limit <n>] [--min-volume <n>] [--refresh]`.
`seeds` uses Google Ads `keywords_for_keywords` (1-20 seeds, one per argument); `site` uses
`keywords_for_site` for `--domain` (optional, defaults to the client's domain); `competitor_ranked` uses Labs
ranked keywords for `--domain`, which is required and must be the competitor's host (no default; `bad_domain` otherwise), with `rankPosition`/`rankUrl`; `gap` returns keywords the
`--competitor` domain ranks for and the client does not. `limit` defaults to 200 (max 1000);
`minVolume` drops rows below that volume. Google Ads modes use the client's state/city; Labs modes
use the country and include difficulty. Ideas cost more than metrics ($0.09 per Google Ads call;
Labs $0.012 + $0.00012 per row) and count toward the same client cap and workspace DataForSEO cap.
Cached rows cost 0, and their volume also seeds the keyword-metrics cache.

Three read-only fix-data reads give an agent what it needs to fix findings:

```bash
palsync audithelm link-checks [clientId] [--all]          # broken links only (non-OK state or HTTP >= 400); --all = every link
palsync audithelm page-facts [clientId] [--url <pageUrl>] # per-page facts (lang, viewport, headings, images, links, entity...)
palsync audithelm requirements [reqId...]                 # rule title, source, method, explanation, remediation hint
```

The MCP tools are `audithelm_link_checks` (`brokenOnly`, default true), `audithelm_page_facts`
(`url`), and `audithelm_requirements` (`reqIds`). An older deployed AuditHelm that does not know
these actions answers `unknown_action`; the error then says to update AuditHelm.

### Verification and final review settings

Run `palsync --settings` for the terminal picker, or set values directly with `palsync settings`.
PalSync has two front ends over the same preferences: the terminal launcher and the Electron
desktop GUI in `gui/` (Chip Pal Builder), whose **File → PalSync Settings…** dialog reads and
writes the same `~/.palsync/config.json`.

- **Verification:** Fast — basic checks; Standard (default) — check what changed without testing
  everything; Thorough — run the full set of relevant checks.
- **Final review:** Off — finish when done; Ask me (default) — offer a final review when done;
  Automatic — always run one final review.

`palsync verify` explains what will run for the current local changes without logging in, opening a
browser, or calling a model.

### `palsync stats` — session observability

`palsync stats` (and the `pal_stats` MCP tool) is the single stats surface; both render the same
aggregation core, and collection underneath them is automatic — nothing has to be recorded by hand.
One report covers model usage, PalSync's tool footprint (raw/returned bytes, condensation ratio,
largest response, duration, cache hit rates), the generated context manifest with its locally stable
prefix and first changed section, and verification-evidence counts. Every metric is labeled exact,
measured, estimated, or unavailable: palsync can't see provider cache state or model billing, so it
reports model spend only when a harness hands it real figures and never estimates one. When two
sources describe the same metric, the most direct one wins and the others are named, never summed.
(`palsync cost` and `palsync ctx` are deprecated aliases that print this same report.) Set `PALSYNC_NO_CACHE=1` to bypass the content-addressed per-file
lint cache; push-gate decisions, server state, drift, locks, and runtime results are never cached.

### `palsync hooks check|repair` — Claude Code hook recovery

The launcher installs three Claude Code hooks (Stop completion gate, PreToolUse guard,
PostToolUse diagnostics) into `<workspace>/.claude/settings.json` with pinned absolute commands —
never a bare `palsync` from PATH. If a session's hooks fail with
`palsync: unknown subcommand 'hook'`, a legacy form (the bare `palsync hook … --mode claude`,
which resolves whatever `palsync` is first on your PATH, or an old node+script form) is still in
effect:

```sh
palsync hooks check    # which hooks are ok / stale / missing
palsync hooks repair   # migrate legacy forms + install missing hooks (user hooks preserved)
```

The launcher already migrates these at every launch; `hooks repair` is the same migration without
relaunching. PalSync writes only `<workspace>/.claude/settings.json` — it never touches
`~/.claude/settings.json` (user) or `<workspace>/.claude/settings.local.json` (project-local).
Claude Code merges hooks from all three files, so a legacy entry in one of the other two keeps
failing even after repair. `hooks check`/`repair` detect and report such entries and print the
manual remediation; they never modify those files.

## Sync safety

- **Pull is a sync, not a wipe.** New un-pushed files are preserved with their `pal.json` entries; a local file is deleted only when the server actually deleted it.
- **Pull refuses rather than overwrites.** Un-pushed local edits to server-tracked files make pull refuse and name the files.
- **The launcher checks too.** Re-running `palsync` into a workspace with un-pushed changes prompts: push first (recommended), merge, pull anyway, skip, or quit — never a silent overwrite. The recent-Pal shortcut runs this same code, so it has the same guard.
- **The MCP server never exits on its own.** Idle releases only the pal lock (a courtesy to teammates); the next tool call re-locks.

## Workspace folders

The wizard's default is `~/PalBuilder/<pal-name>` — unchanged, and what you get if you just press
Enter. Any other folder works: type an absolute path, a relative one, `~`-prefixed, or one with
spaces. Whatever you pick is remembered per pal and reused on every later `palsync`, so the question
is asked once. `palsync --dir <path>` overrides it for one session and does **not** change what is remembered (for a pal
with no history yet there is no preference to protect, so its first launch establishes one); the menu's
**Change workspace directory…** is what changes the remembered folder.

A remembered folder is a preference, not proof of identity — `.palsync.json` inside it and the
server you authenticate against stay authoritative:

- A folder belonging to a **different pal**, or one created on a **different cloud**, is refused (nothing in it is touched). This applies to the remembered path, a path you type, and `--dir`.
- A **non-empty folder with no PalSync workspace** in it is never adopted or overwritten — that is how a mistyped parent directory (`~/projects` instead of `~/projects/My-Pal`) stays safe. The question comes back with the safe default; answering with a path that was already refused ends the launch with the error rather than looping or giving in.
- If the remembered folder is **missing or moved**, palsync offers to pick the new location or to open another pal; it never creates a replacement checkout somewhere unexpected.
- A **renamed pal** keeps its local folder (only the display name updates), and a **deleted or no-longer-accessible pal** is reported as such — a transport failure is reported as a failure, not as a missing pal.

## Bundled skills

Every skill is injected on every setup — they cost no context until the agent opens one.

**PalBuilder coding:** `palbuilder-core`, `palbuilder-frontend`, `palbuilder-workflow`,
`palbuilder-data`, `palbuilder-realtime`, `palbuilder-email`, `palbuilder-seo` — markup, workflow
JS, data access, background jobs, WebSockets, email, and SEO done right.

**UI quality:** `palbuilder-frontend` carries a short CSS-reuse rule and an on-demand
`references/ui-quality.md` bar (hierarchy, states, contrast, 390px mobile) for visible UI work.

**SEO operations (AuditHelm):** run `/audithelm-init` once per pal (login through a hidden prompt
or a secret file, link the site's AuditHelm client, SEO drift baseline, `.palsync/seo-context.md`
brief). Then `/seo-triage`, `/seo-striking`, `/seo-fix <findingId>`, `/seo-geo`, and `/seo-verify`
work on the linked site. They share one rule set (`shared/references/seo-rules.md`): every change is
shown as a gated diff with a 4-field rubric and waits for your approval before a push; only
`/seo-verify`, and `/seo-autofix` after you agree, queue a paid AuditHelm recheck. `/seo-autofix` runs the full audit, fixes and pushes
the safe AUTO class (`shared/references/seo-autofix-classes.md`) when all local checks pass, and asks
you to approve each HUMAN-judgment item. After the AUTO push it re-runs `palsync seo audit` and fixes
technical Lighthouse failures (AUTO) until every category on every page scores >= 95, for at most 3
rounds, stopping early when no score improves; claim or content changes stay HUMAN. It queues a recheck only after you agree, when the last check
is missing or older than 7 days. You still deploy in PalBuilder. Reports go to `.palsync/seo-reports/`.

**Goal-to-ship (autonomous builds):**

1. **`pal-spec`** asks about what you want in plain language (no coding knowledge needed), confirms a plain-English summary, and writes `GOAL.md` (the approved outcome and acceptance checks, each with a runnable `pal_exercise` script where it can be scripted, plus fixed contracts, constraints, and non-goals). A fresh-context reviewer checks every script against its sentence before you approve.
2. **`pal-loop`** builds it: plan, delegate the code to a builder subagent, push, then verify the acceptance checks with `pal_exercise` and a fresh-context verifier. Failing checks go back to the same builder; after three rounds the check becomes a recorded blocker. Write-the-least-code restraint applies by default.
3. **`pal-review`** checks a finished build against the goal in a fresh context and returns a verdict + fix list. It runs at the end only, and only when your review setting asks for it.
4. **`pal-fix`** handles bugs and small enhancements without the goal ceremony: reproduce (or inspect) → minimal diff → prove it.

Existing pals need no onboarding phase: inspect the area you are changing, use `pal_impact` when
dependency risk is unclear, edit, and verify in proportion to the change.

Say *"spec out \<what you want\>"* to start, *"run the loop"* to execute, *"fix \<what's broken\>"*
for a correction. Deep detail lives in each skill's `references/*.md`, loaded on demand.

## Limitations

The agent can **edit any existing file of any type**, and **create** pages, fragments, scripts,
workflows, emails, images, styles, attachments, wizards, documents, and datasets (via
`pal_sync_datasets`). The only things it can't create — the server rejects them on push — are
**fonts and dataviews/data/datalists**: make those in PalBuilder first, then palsync edits them
normally.

## Troubleshooting

<details>
<summary>The startup menu doesn't show a pal I opened (or shows a stale folder)</summary>

Recent pals live in `~/.palsync/config.json` under `recentPals` — plain JSON, no secrets, at most
20 entries. A pal is added **after** a launch succeeds, so a cancelled login, a lock refusal, or an
aborted un-pushed-changes prompt never adds one. If a folder was moved, use **Change workspace
directory…** in the menu (or delete that entry and re-open the pal through the wizard); if you want
a clean slate, delete the `recentPals` key — palsync recreates it on the next successful launch and
nothing else in the file is affected. Set `PALSYNC_DEBUG=1` to have history problems (unreadable
config, unparsable entries, failed writes) reported on stderr instead of silently ignored.
</details>

<details>
<summary><code>palsync --version</code> shows an old version after install</summary>

You have more than one Node installation (e.g. Homebrew node *and* nvm), each with its own global
npm prefix. `npm install -g` writes to the prefix of whichever `npm` ran, but your PATH may resolve
`palsync` from a different prefix. Diagnose:

```sh
which -a palsync                  # any line OTHER than the first is shadowed
grep version "$(npm root -g)/palsync/package.json"   # what npm just wrote
```

Fix: run the install command with the npm that owns the winning bin, e.g.
`/opt/homebrew/bin/npm install -g https://codeload.github.com/contractpal/palsync/tar.gz/refs/heads/main --ignore-scripts --include=optional`
— or uninstall the stale copy first.
</details>

<details>
<summary>Install fails with <code>ESTRICTALLOWSCRIPTS</code> (npm 11 allow-scripts)</summary>

npm 11's `strict-allow-scripts` can abort installs that run lifecycle scripts. The Quick-start
command already avoids this (installs with scripts off, then fetches Chromium separately), and so
does `palsync upgrade` on 0.27.0+. Set `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1` before the Chromium
step to skip the download.
</details>

<details>
<summary>Why the tarball URL instead of <code>npm install -g github:contractpal/palsync</code>?</summary>

The git shorthand makes npm clone into a temporary prep directory and run the postinstall *there*,
which can fail (unsettled module resolution, Windows file locking, npm 11 script gates) and abort
the whole install with `git dep preparation failed`. The tarball URL writes the package straight to
its final location. `palsync upgrade` uses the same mechanism, pinned to an immutable commit SHA.
Force a clean reinstall by adding `--force` to the install command.
</details>

<details>
<summary>Claude Code hooks fail with <code>palsync: unknown subcommand 'hook'</code></summary>

A legacy hook form is still active: the bare <code>palsync hook … --mode claude</code> (which
resolves whatever <code>palsync</code> is first on your PATH, possibly a stale binary) or an old
node+script form. Run <code>palsync hooks check</code>, then <code>palsync hooks repair</code> in
the workspace — legacy forms in <code>.claude/settings.json</code> are migrated in place and
missing hooks are installed. If the check reports entries in <code>~/.claude/settings.json</code>
or <code>.claude/settings.local.json</code>, PalSync cannot migrate those files (it never writes
them): remove the entries manually or move them into <code>.claude/settings.json</code> and re-run
<code>palsync hooks repair</code>.
</details>

<details>
<summary>Headless Linux credential storage</summary>

A Secret Service provider (e.g. <code>gnome-keyring</code>) must be available for keychain storage —
see <a href="./HEADLESS.md">HEADLESS.md</a>.
</details>

## License

MIT — see [LICENSE](./LICENSE).
