#!/usr/bin/env node
"use strict";
// palsync — the terminal launcher. Logs in, selects a pal, pulls + locks + injects context +
// registers the MCP server, then opens Claude Code in the workspace. No vscode, no env vars
// (credentials live in the OS keychain).
// Heavy imports are deliberately NOT loaded here. The launcher chain pulls in
// src/platform/keychain -> @napi-rs/keyring, a NATIVE .node addon; on Windows a loaded addon
// cannot be unlinked, so `palsync upgrade` (which spawns `npm install -g` over this very
// package) made npm fail to remove its own old binary. Lightweight commands — --version,
// upgrade, subcommands, setup, help — must dispatch before anything requires the launcher.
const pkg = require("../package.json");

// --version / -v: print the build and exit (works regardless of Node/Claude prereqs, so QA and
// the team can report exactly which build they're on). Handled before anything else.
const argv = process.argv.slice(2);
if (argv.includes("--version") || argv.includes("-v")) {
    const { installedSha } = require("../src/cli/upgradeCommand");
    const sha = installedSha();
    process.stdout.write("palsync " + pkg.version + (sha ? " (" + sha.slice(0, 7) + ")" : "") + "\n");
    process.exit(0);
}

// Subcommands: `palsync push|pull|status` — headless sync that needs NO MCP server and NO agent
// (the recovery path when a session ends before a push, and a plain terminal workflow). They
// skip the launcher preflight entirely: no Claude/Codex required, just .palsync.json + keychain.
const SUBCOMMANDS = ["push", "pull", "merge", "status", "test", "preview", "open", "fetch", "screenshot", "validate", "doctor", "sync-datasets", "seo-audit", "seo", "audithelm", "exercise", "stats", "usage", "cost", "ctx", "review", "completion", "hook", "hooks", "regression", "goal-lint", "settings", "verify", "icon", "store-image"];
// Normalize underscores so `palsync sync_datasets` runs sync-datasets instead of falling through.
// In the test-07 run that fall-through opened the interactive launcher inside an agent's shell,
// which hung on a prompt — and the agent's `pkill -f palsync` to unstick it killed the session's
// own MCP server.
const subcmd = argv[0] && !argv[0].startsWith("-") ? argv[0].replace(/_/g, "-") : undefined;
if (SUBCOMMANDS.includes(subcmd)) {
    // `hook` runs on every agent Edit/Write/Stop in every project, so it skips syncCommands' heavy imports.
    const pending = subcmd === "icon" ? require("../src/cli/iconCommand").run(subcmd, argv.slice(1))
        : subcmd === "store-image" ? require("../src/cli/storeImageCommand").run(subcmd, argv.slice(1))
        : subcmd === "hook" ? require("../src/cli/hookCommand").run(subcmd, argv.slice(1))
        : subcmd === "seo" ? require("../src/cli/seoCommand").run(argv.slice(1))
        : subcmd === "audithelm" ? require("../src/cli/audithelmCommand").run(argv.slice(1))
        : require("../src/cli/syncCommands").run(subcmd, argv.slice(1));
    pending
        .then(code => process.exit(code))
        .catch(err => {
            process.stderr.write("palsync " + argv[0] + " failed: " + (err && err.message ? err.message : err) + "\n");
            process.exit(1);
        });
    return; // launcher flow below never runs for subcommands
}

// `palsync context` was renamed to `palsync ctx` (2026-07-18) to end the name collision with the
// MCP `pal_context` tool. Reject the retired name explicitly — without this it is not a known
// subcommand and falls through to the interactive launcher, which hangs in an agent shell (the
// exact test-07 failure mode noted above). A weak model reaching for `pal_context` must fail fast.
if (subcmd === "context") {
    process.stderr.write(
        "`palsync context` was renamed to `palsync ctx` (the offline context-manifest inspector).\n" +
        "For PalBuilder contract sections, call the MCP tool `pal_context` — not the CLI.\n");
    process.exit(2);
}

// `palsync setup` — NON-INTERACTIVE workspace creation (headless / autonomous boxes). Has its
// own module + flags (incl. --agent), so it's dispatched before the interactive launcher's
// flag parsing. No preflight (no agent binary required just to prepare a workspace).
if (argv[0] === "setup") {
    require("../src/cli/setupCommand").run(argv.slice(1))
        .then(code => process.exit(code))
        .catch(err => {
            process.stderr.write("palsync setup failed: " + (err && err.message ? err.message : err) + "\n");
            process.exit(1);
        });
    return;
}
// `palsync login [--otp]` — interactive keychain login (and OTP session) for a cloud/account.
if (argv[0] === "login") {
    require("../src/cli/loginCommand").run(argv.slice(1))
        .then(code => process.exit(code))
        .catch(err => {
            process.stderr.write("palsync login failed: " + (err && err.message ? err.message : err) + "\n");
            process.exit(1);
        });
    return;
}
// `palsync upgrade` — self-update to the latest commit on the default branch. No workspace/agent needed.
if (argv[0] === "upgrade") {
    require("../src/cli/upgradeCommand").run(argv.slice(1))
        .then(code => process.exit(code))
        .catch(err => {
            process.stderr.write("palsync upgrade failed: " + (err && err.message ? err.message : err) + "\n");
            process.exit(1);
        });
    return;
}
if (argv[0] === "help" || argv.includes("--help") || argv.includes("-h")) {
    process.stdout.write(
        "palsync — PalBuilder + AI agents\n\n" +
        "  palsync                 launch: recent Pals (or the full picker) → login → pull+lock → inject skills → open agent\n" +
        "  palsync setup --pal \"<name>\"   headless workspace creation (no prompts; for autonomous/agent boxes)\n" +
        "  palsync push|pull|status|test|preview|open|validate|sync-datasets   headless ops for a workspace (no MCP/agent needed)\n" +
        "  palsync upgrade [--check]   self-update to the latest commit on the default branch\n" +
        "  palsync --dir <path>    exact workspace folder for THIS SESSION ONLY (the remembered folder is kept; same path meaning as setup --dir)\n" +
        "  palsync --agent codex|pi|opencode|gemini|cursor|copilot|antigravity   use another agent instead of Claude Code (default: claude)\n" +
        "                         pi: palsync + Playwright MCP servers from .pi/mcp.json, launched with --tools +codemode\n" +
        "  palsync --eval [spec]   benchmark-harness mode: pick a spec, force create-pal, inject SPEC.md\n" +
        "  palsync --settings      choose how much checking PalSync does, and whether to review at the end\n" +
        "  palsync --version       print the build\n\n" +
        require("../src/cli/syncCommands").USAGE + "\n"
    );
    process.exit(0);
}

// Any other positional word is an unknown subcommand — refuse it. The launcher takes flags only,
// so falling through here used to open the interactive UI on a typo (`palsync sync_datasets`),
// which hangs a non-interactive caller on a prompt.
if (subcmd && subcmd !== "setup" && subcmd !== "upgrade") {
    process.stderr.write("palsync: unknown subcommand '" + argv[0] + "'. Valid: " +
        SUBCOMMANDS.join(", ") + ", setup, upgrade, help.\n");
    process.exit(1);
}

// Flag parsing (no side effects beyond validation) runs before the TTY guard, so a mistyped
// flag is reported as a flag error even from a pipe — not as "needs a terminal".

// --agent <claude|codex|pi>: choose the coding agent. Default Claude Code (and, when the flag is
// absent, the interactive picker still runs — agentFlag stays undefined). Threaded through
// preflight (which agent's binary to check) and run() → setup() (injection + MCP destinations).
// Pi is launched with --tools +codemode (src/launcher/agents.js) and reads .pi/mcp.json.
// Validated against the agents registry (single source of truth) so new agents need no change here.
function parseAgentFlag(args) {
    let val;
    const i = args.indexOf("--agent");
    if (i !== -1) val = args[i + 1];
    else { const eq = args.find(a => a.startsWith("--agent=")); if (eq) val = eq.slice("--agent=".length); }
    if (val === undefined) return undefined; // no flag → default flow (interactive picker)
    val = String(val).toLowerCase();
    const agents = require("../src/launcher/agents");
    const agent = agents.resolve(val);
    if (!agent) {
        const keys = agents.AGENTS.map(a => a.key).join(", ");
        process.stderr.write("Unknown --agent '" + val + "'. Use one of: " + keys + " (default: claude).\n");
        process.exit(1);
    }
    return agent.key;
}
const agentFlag = parseAgentFlag(argv);

// --eval [name]: benchmark-harness mode. Adds a "pick a spec" step before login, forces
// create-mode, prefills the new-pal name from the spec, and injects SPEC.md/EXECUTION.md
// into the workspace after setup. Boolean form (`--eval`)
// shows the interactive spec picker; `--eval <key>` / `--eval=<key>` resolves it directly.
function parseEvalFlag(args) {
    if (!args.includes("--eval") && !args.some(a => a.startsWith("--eval="))) return undefined;
    let val;
    const i = args.indexOf("--eval");
    if (i !== -1) val = args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : true;
    else { const eq = args.find(a => a.startsWith("--eval=")); if (eq) val = eq.slice("--eval=".length); }
    return val; // true (interactive picker) | string key
}
const evalFlag = parseEvalFlag(argv);

// --dir <path>: the EXACT workspace folder for this session — the same meaning as
// `palsync setup --dir`. A one-session override: it does NOT replace the remembered
// directory for a recent Pal (see recordLaunch in src/launcher/index.js) and skips the
// directory prompt in the full wizard. `~`, relative paths, and paths with spaces are fine.
function parseDirFlag(args) {
    const i = args.indexOf("--dir");
    const eq = args.find(a => a.startsWith("--dir="));
    if (i === -1 && !eq) return undefined;   // no flag → remembered / prompted directory
    const val = i !== -1 ? args[i + 1] : eq.slice("--dir=".length);
    if (!val || val.startsWith("--")) {
        process.stderr.write("palsync: --dir needs a directory path (e.g. --dir \"~/projects/My-Pal\").\n");
        process.exit(1);
    }
    return val;
}
const dirFlag = parseDirFlag(argv);

// The interactive launcher needs a real terminal — refuse cleanly when run from a pipe or an
// agent's shell tool instead of hanging forever on an invisible prompt.
if (!process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write("palsync: the interactive launcher needs a terminal (stdin/stdout is not a TTY).\n" +
        "Headless use: `palsync setup --pal \"<name>\"` to create a workspace, or the subcommands (" +
        SUBCOMMANDS.slice(0, 6).join(", ") + ", ...). If you are an agent inside a palsync session, use the pal_* MCP tools instead.\n");
    process.exit(1);
}

(async () => {
    // Node is the runtime palsync itself runs on, so it is validated before anything else. The
    // agent's own prerequisites (Claude Code / Codex / Pi / OpenCode …) are checked inside run(),
    // once it is known which agent this session will actually open — a Pi user is never asked to
    // install Claude Code.
    const preflight = require("../src/preflight");
    const { loadClack } = require("../src/platform/uiPrompts");
    const { run } = require("../src/launcher/index");
    preflight.assertNode();
    const clack = await loadClack(); // @clack/prompts is ESM-only; dynamic import works on Node 18+
    clack.intro("palsync — PalBuilder + AI agents");
    const policy = require("../src/core/policy");
    if (argv.includes("--settings")) {
        const chosen = await require("../src/launcher/prompts").pickSettings(policy.resolve(), clack);
        policy.set("verification", chosen.verification);
        policy.set("review", chosen.review);
    }
    clack.log.info(policy.summaryLine() + "   (change: palsync settings)");
    const result = await run({
        agent: agentFlag,
        evalSpec: evalFlag,
        workspaceDir: dirFlag,
        preflight: (agentKey) => preflight.run({ agent: agentKey }),
        log: (m) => clack.log.step(m)
    });
    if (!result) { clack.cancel("Cancelled."); process.exit(1); }
    clack.log.info(
        "Creatable here: pages, fragments, scripts, workflows, emails, images, styles, attachments, documents.\n" +
        "Fonts and dataviews/data/datalists are PalBuilder-only (palsync edits them; datasets via sync-datasets). See README."
    );
    clack.outro("Workspace ready at " + result.workspaceDir + " — handing off to " + result.agent.label + ".");
    // If we launched the agent, keep the process alive until it exits so the terminal is handed over.
    if (result.child) {
        result.child.on("exit", (code) => process.exit(code || 0));
    } else {
        process.exit(0);
    }
})().catch(err => {
    process.stderr.write("palsync failed: " + (err && err.stack ? err.stack : err) + "\n");
    process.exit(1);
});
