"use strict";

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawnSync } = require("node:child_process");
const metadata = require("../src/mcp/pi-tools.json");
const { routeTools, eagerToolNames, activateAdditively, hasPiMcpCollision, piUsageEntry, appendPiUsage,
    isPalsyncWorkspace, piUsageSnapshot, piUsageBoundary, completionFingerprint, completionFollowUp,
    piWriteEvent, piAppendContent, promptGuidelinesFor, activationGuidance, promptToolNames, isPalReviewPrompt } = require("../src/core/piHelpers");
const { TOOLS } = require("../src/mcp/tools");
const { serializeToolDefinitions } = require("../src/mcp/toolSchema");
const registerPi = require("../src/mcp/registerPi");

test("published package contains every static relative require from src", () => {
    const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), "palsync-npm-cache-"));
    const packed = spawnSync("npm", ["pack", "--dry-run", "--json", "--ignore-scripts"], {
        cwd: path.join(__dirname, ".."), encoding: "utf8",
        // npm is npm.cmd on Windows - spawnSync can't resolve that without a shell (confirmed:
        // ENOENT there without this), unlike POSIX where the plain "npm" binary resolves directly.
        shell: true,
        env: Object.assign({}, process.env, { npm_config_cache: cacheDir })
    });
    try {
        assert.equal(packed.status, 0, packed.stderr);
        const published = new Set(JSON.parse(packed.stdout)[0].files.map(file => file.path));
        const sourceFiles = [...published].filter(file => /^src\/.*\.js$/.test(file));
        for (const file of sourceFiles) {
            const source = fs.readFileSync(path.join(__dirname, "..", file), "utf8");
            for (const match of source.matchAll(/require\(["'](\.{1,2}\/[^"']+)["']\)/g)) {
                const base = path.posix.normalize(path.posix.join(path.posix.dirname(file), match[1]));
                const candidates = [base, base + ".js", base + ".json", path.posix.join(base, "index.js")];
                assert.ok(candidates.some(candidate => published.has(candidate)), file + " requires unpublished " + match[1]);
            }
        }
    } finally {
        fs.rmSync(cacheDir, { recursive: true, force: true });
    }
});

test("Pi tool metadata is generated from the MCP schema without drift", () => {
    const expected = serializeToolDefinitions(TOOLS);
    assert.deepStrictEqual(metadata.map(({ groups, keywords, ...tool }) => tool), expected);
});

test("generated Pi metadata keeps dataset routing singular and plural", () => {
    const expected = ["pal_dataset_query", "pal_sync_datasets"];
    for (const query of ["dataset", "datasets"]) {
        assert.deepStrictEqual(routeTools(query, metadata).sort(), expected, query);
    }
});

test("every MCP tool is reachable by a deterministic keyword or group", () => {
    const reachable = new Set();
    for (const query of ["sync", "browser", "runtime", "project", "spec"]) {
        for (const name of routeTools(query, metadata)) reachable.add(name);
    }
    assert.deepStrictEqual([...reachable].sort(), TOOLS.map(tool => tool.name).sort());
    assert.deepStrictEqual(routeTools("browser testing", metadata).includes("pal_screenshot"), true);
    assert.deepStrictEqual(routeTools("browser testing", metadata).includes("pal_test"), true);
});

test("Pi registers every routed tool before activating the eager subset", () => {
    const source = fs.readFileSync(path.join(__dirname, "..", "pi-extension", "index.ts"), "utf8");
    const registerAll = source.indexOf("for (const tool of metadata as any[]) registerMcpTool(tool);");
    const activateEager = source.indexOf("activate(eagerToolNames(metadata as any[]));");
    assert.ok(registerAll >= 0, "all deferred tools must be registered during session_start");
    assert.ok(registerAll < activateEager, "deferred tools must be registered before activation");
    assert.match(source, /Before calling a required inactive pal_\* tool, call pal_tools once with its exact name/);
    assert.match(source, /combine immediately needed names, but skip already-active tools/);
    assert.match(source, /After pal_tools returns Activated[\s\S]*attempt the required pal_\* tool directly/);
    assert.match(source, /Do not claim activation failed or fall back to the PalSync CLI/);
    const loop = fs.readFileSync(path.join(__dirname, "..", "bundled-context", "skills", "pal-loop", "SKILL.md"), "utf8");
    assert.match(loop, /before calling a required inactive `pal_\*` tool, call `pal_tools` once with its exact name/i);
    assert.match(loop, /`pal_status` \(activate it first in Pi if inactive\)/);
});

test("Pi activation is eager-small and additive with a mocked ExtensionAPI", () => {
    const state = { active: ["read", "bash"] };
    const pi = {
        getActiveTools: () => state.active,
        setActiveTools: names => { state.active = names; }
    };
    const eager = ["pal_tools", ...eagerToolNames(metadata)];
    assert.ok(eager.length <= 5);
    assert.ok(eager.includes("pal_stats"), "pal-loop's deterministic completion read must not need pal_tools");
    pi.setActiveTools(activateAdditively(pi.getActiveTools(), eager));
    pi.setActiveTools(activateAdditively(pi.getActiveTools(), routeTools("browser", metadata)));
    for (const name of eager) assert.ok(state.active.includes(name));
    assert.ok(state.active.includes("pal_preview"));
    assert.equal(new Set(state.active).size, state.active.length);
});

test("Pi collision detection recognizes pi-mcp's PalSync prefix", () => {
    assert.equal(hasPiMcpCollision(["read", "mcp_other_tool"]), false);
    assert.equal(hasPiMcpCollision(["mcp_palsync_pal_validate"]), true);
});

test("Pi usage telemetry is local, schema-stable, and never estimates cost", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "palsync-pi-usage-"));
    const event = { toolName: "pal_validate", content: [{ type: "text", text: "12345" }], isError: false };
    assert.deepStrictEqual(piUsageEntry(event, null), {
        schema: "palsync/pi-usage/1", tool: "pal_validate", bytes: 5, tokenEstimate: 2,
        provider: null, model: null, cost: null, currency: null, isError: false
    });
    // Telemetry never writes outside a PalSync workspace — no stray .palsync/ in unrelated repos.
    assert.equal(appendPiUsage(ws, event, null), null);
    assert.equal(fs.existsSync(path.join(ws, ".palsync")), false);
    fs.writeFileSync(path.join(ws, "spec.json"), "{}\n");
    assert.equal(appendPiUsage(ws, event, null), null, "an unrecognized spec.json alone must not activate PalSync");
    fs.writeFileSync(path.join(ws, "spec.json"), "{\"version\":1,\"chunks\":[]}\n");
    const file = appendPiUsage(ws, event, { provider: "anthropic", id: "model-x" });
    assert.ok(file);
    const stored = JSON.parse(fs.readFileSync(file, "utf8"));
    assert.equal(stored.provider, "anthropic");
    assert.equal(stored.model, "model-x");
    assert.equal(stored.cost, null);
    assert.equal(appendPiUsage(ws, { toolName: "bash", content: [] }, null), null);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("Pi usage snapshots match Pi's cumulative counters and boundaries stay narrow", () => {
    const entries = [
        { type: "message", message: { role: "assistant", usage: { input: 10, cacheRead: 4, output: 2, cacheWrite: 1, cost: { total: 0.01 } } } },
        { type: "message", message: { role: "toolResult", usage: { input: 3, cacheRead: 1, output: 0, cacheWrite: 0, cost: { total: 0.02 } } } },
        { type: "compaction", usage: { input: 2, cacheRead: 0, output: 1, cacheWrite: 0, cost: { total: 0.03 } } },
        { type: "message", message: { role: "user", usage: { input: 999, cacheRead: 999, output: 999, cacheWrite: 999, cost: { total: 9 } } } }
    ];
    assert.deepEqual(piUsageSnapshot(entries), { input: 15, cacheRead: 5, output: 3, cacheWrite: 1, cost: 0.06 });
    // Measurement starts with the Pi session, so no agent-visible bookkeeping command exists.
    assert.equal(piUsageBoundary({ toolName: "bash", input: { command: "palsync usage start --phase build" } }), null);
    assert.deepEqual(piUsageBoundary({ toolName: "bash", input: { command: "palsync review check" } }), { boundary: "end", phase: "review" });
    assert.equal(piUsageBoundary({ toolName: "bash", input: { command: "echo palsync review check" } }), null);
    const source = fs.readFileSync(path.join(__dirname, "..", "pi-extension", "index.ts"), "utf8");
    assert.match(source, /piUsageSnapshot\(ctx\.sessionManager\.getEntries\(\)\)/);
    assert.match(source, /palsync", \["usage", "capture"/);
    assert.match(source, /pi\.on\("before_agent_start"/, "the first agent turn establishes its phase");
    assert.match(source, /if \(activePhase && activePhase !== phase\) await captureBoundary\(ctx, activePhase, "end"\)/,
        "a review turn closes an open build window instead of overlapping it");
    assert.match(source, /pi\.on\("session_shutdown", async/, "shutdown awaits the open phase before teardown");
    assert.doesNotMatch(source, /session_start[\s\S]{0,500}captureBoundary\(ctx, "build", "start"\)/);
    assert.match(source, /meta\["palsync\/runtime"\] = liveUsage/, "live counters reach pal_stats through request _meta");
    assert.doesNotMatch(source, /arguments: \{[^}]*runtime/, "runtime must never be a model-visible argument");
});

test("Pi prompt preactivation is narrow and review detection requires the expanded bundled skill", () => {
    assert.deepEqual(promptToolNames("take a screenshot", metadata), ["pal_screenshot"]);
    assert.deepEqual(promptToolNames("please pal_exercise", metadata), ["pal_exercise"]);
    assert.deepEqual(promptToolNames("review browser test the design", metadata), []);
    const ws = path.join(os.tmpdir(), "pal-review-workspace");
    const skill = path.join(ws, ".agents/skills/pal-review/SKILL.md");
    assert.equal(isPalReviewPrompt('<skill name="pal-review" location="' + skill + '">', [{ location: skill }], ws), true);
    assert.equal(isPalReviewPrompt("review this", [{ location: skill }], ws), false);
});

test("Pi completion handling is settled, workspace-scoped, and loop-resistant", () => {
    const source = fs.readFileSync(path.join(__dirname, "..", "pi-extension", "index.ts"), "utf8");
    // session_start must bail out in non-workspace dirs — tools/client never activate outside a PalSync repo.
    assert.match(source, /pi\.on\("session_start"[\s\S]{0,120}?if \(!isPalsyncWorkspace\(ctx\.cwd\)\) return;/);
    assert.match(source, /pi\.on\("agent_settled"/);
    assert.doesNotMatch(source, /pi\.on\("agent_end"/);
    assert.match(source, /sendMessage\(\{ customType: "palsync-completion", content: followUp\.message/);
    assert.doesNotMatch(source, /sendUserMessage\(followUp/, "a correction must never pose as the user");
    assert.match(source, /if \(event\?\.aborted \|\| !isPalsyncWorkspace\(ctx\.cwd\)\) return;/);

    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "palsync-pi-completion-"));
    assert.equal(isPalsyncWorkspace(ws), false);
    fs.writeFileSync(path.join(ws, "spec.json"), "{\"openapi\":\"3.0.0\",\"paths\":{}}\n");
    assert.equal(isPalsyncWorkspace(ws), false, "an OpenAPI-like spec.json alone must not mark a workspace");
    fs.writeFileSync(path.join(ws, "spec.json"), "{\"version\":1,\"chunks\":[]}\n");
    assert.equal(isPalsyncWorkspace(ws), true, "a recognized PalSync spec.json alone marks a workspace");
    fs.rmSync(path.join(ws, "spec.json"));
    fs.writeFileSync(path.join(ws, "GOAL.md"), "# goal\n");
    assert.equal(isPalsyncWorkspace(ws), true, "an unmigrated GOAL.md alone still marks a workspace");
    const gate = { code: "REVIEW_FAILED", allow: false, message: "Review missing" };
    const fingerprint = completionFingerprint(ws, gate);
    const first = completionFollowUp(gate, fingerprint, null);
    assert.ok(first);
    assert.match(first.message, /NOT a message from the user[\s\S]*never user approval/);
    assert.equal(completionFollowUp(gate, fingerprint, first.fingerprint), null, "unchanged failure does not loop");
    // Workspace churn (review rewrites, evidence log) is not a new state; only a new verdict is.
    fs.writeFileSync(path.join(ws, "REVIEW.md"), "changed");
    fs.mkdirSync(path.join(ws, ".palsync"));
    fs.writeFileSync(path.join(ws, ".palsync", "tool-evidence.jsonl"), "{}\n");
    assert.equal(completionFingerprint(ws, gate), fingerprint, "file churn does not refire the correction");
    const reviewed = Object.assign({}, gate, { review: { verdict: "CHANGES-NEEDED" } });
    const changed = completionFingerprint(ws, reviewed);
    assert.notEqual(changed, fingerprint);
    assert.ok(completionFollowUp(reviewed, changed, first.fingerprint), "a new verdict can trigger one correction");
    assert.equal(completionFingerprint(ws, Object.assign({}, reviewed, { message: "other" })), changed);
    for (const allowed of [
        { code: "COMPLETE", allow: true }, { code: "NOT_APPLICABLE", allow: true }, { code: "BLOCKED_HANDOFF", allow: true }
    ]) assert.equal(completionFollowUp(allowed, completionFingerprint(ws, allowed), null), null);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("Pi write events translate to the Claude shape the hook cores expect", () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "palsync-pi-write-"));
    fs.writeFileSync(path.join(ws, ".palsync.json"), "{}");
    // Pi names its editors in lowercase and its path field `path`; the cores read `file_path`.
    for (const [toolName, expected] of [["edit", "Edit"], ["write", "Write"], ["EDIT", "Edit"]]) {
        const event = piWriteEvent(ws, { toolName, input: { path: "pages/home.html" } });
        assert.equal(event.tool_name, expected);
        assert.equal(event.tool_input.file_path, "pages/home.html");
        assert.equal(event.cwd, ws);
    }
    // Everything else is not a direct write, or has nothing to check. `bash` is absent for the same
    // reason the Claude guard omits it: deciding which shell commands write means guessing.
    for (const event of [{ toolName: "read", input: { path: "pages/home.html" } },
        { toolName: "bash", input: { command: "sed -i s/a/b/ pages/home.html" } },
        { toolName: "edit", input: {} }, { toolName: "edit" }, null]) {
        assert.equal(piWriteEvent(ws, event), null, JSON.stringify(event));
    }
    // Outside a PalSync workspace the hooks must not fire at all.
    const bare = fs.mkdtempSync(path.join(os.tmpdir(), "palsync-pi-bare-"));
    assert.equal(piWriteEvent(bare, { toolName: "edit", input: { path: "pages/home.html" } }), null);
    assert.equal(piWriteEvent(null, { toolName: "edit", input: { path: "pages/home.html" } }), null);
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(bare, { recursive: true, force: true });
});

test("Pi post-write feedback appends a block and preserves the original result", () => {
    const original = { type: "tool_result", toolName: "edit", content: [{ type: "text", text: "edited" }],
        details: { diff: "@@" }, isError: false };
    const result = piAppendContent(original, "PalSync post-write check: ...");
    assert.equal(result.content.length, 2);
    assert.deepEqual(result.content[0], original.content[0], "the tool's own output must survive intact");
    assert.equal(result.content[1].type, "text");
    // The edit succeeded and stays succeeded -- advisory feedback must never flip isError.
    assert.equal(result.isError, false);
    assert.deepEqual(result.details, original.details);
    // A failed edit keeps its failure, and no text means no result object at all (Pi leaves it alone).
    assert.equal(piAppendContent({ ...original, isError: true }, "x").isError, true);
    assert.equal(piAppendContent(original, null), null);
    assert.equal(piAppendContent(original, ""), null);
    // A result with no content array still yields exactly one appended block.
    assert.equal(piAppendContent({ toolName: "write" }, "only").content.length, 1);
});

test("both Pi hooks reach the same cores through the CLI adapter's --event flag", () => {
    // pi.exec has no stdin channel, so --event is the only way Pi can hand an event to a core. If this
    // breaks, Pi silently loses the guard and post-write feedback while Claude keeps both.
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "palsync-pi-hooks-"));
    fs.writeFileSync(path.join(ws, ".palsync.json"), JSON.stringify({ fileHashes: {} }));
    const cli = path.join(__dirname, "..", "bin", "palsync.js");
    const run = (adapter, event) => spawnSync(process.execPath,
        [cli, "hook", adapter, "--mode", "json", "--dir", ws, "--event", JSON.stringify(event)],
        { encoding: "utf8" });

    const guard = run("guard", piWriteEvent(ws, { toolName: "edit", input: { path: ".palsync.json" } }));
    assert.equal(guard.status, 0, "hook adapters always exit 0");
    assert.equal(JSON.parse(guard.stdout.trim()).blocked, true);

    const allowed = run("guard", piWriteEvent(ws, { toolName: "edit", input: { path: "pages/home.html" } }));
    assert.equal(JSON.parse(allowed.stdout.trim()).blocked, false);

    // A clean workspace has nothing to say, and malformed input fails open rather than erroring out.
    const quiet = run("post-write", piWriteEvent(ws, { toolName: "edit", input: { path: "pages/home.html" } }));
    assert.equal(quiet.status, 0);
    assert.equal(JSON.parse(quiet.stdout.trim()).text, null);
    const broken = spawnSync(process.execPath,
        [cli, "hook", "post-write", "--mode", "json", "--dir", ws, "--event", "{not json"], { encoding: "utf8" });
    assert.equal(broken.status, 0);
    assert.equal(broken.stdout.trim(), "");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("promptGuidelinesFor specifies pal_impact/pal_ast routing as Pi guideline arrays", () => {
    const impact = promptGuidelinesFor("pal_impact");
    assert.equal(impact.length, 1);
    assert.match(impact[0], /Use pal_impact before editing/);
    assert.match(impact[0], /pages\/ or fragments\//);
    assert.match(impact[0], /dependents and registration/);
    const ast = promptGuidelinesFor("pal_ast");
    assert.equal(ast.length, 1);
    assert.match(ast[0], /Use pal_ast for syntax-aware code-shape searches and rewrites/);
    assert.match(ast[0], /grep\/read only for exact text/);
    assert.deepStrictEqual(promptGuidelinesFor("pal_validate"), []);
    assert.deepStrictEqual(promptGuidelinesFor("unknown"), []);
});

test("activationGuidance returns relevant lines in stable order without duplicates", () => {
    const both = activationGuidance(["pal_ast", "pal_impact"]);
    assert.equal(both.length, 2);
    assert.ok(both[0].includes("pal_impact"));
    assert.ok(both[1].includes("pal_ast"));
    const dup = activationGuidance(["pal_impact", "pal_impact", "pal_ast", "pal_impact"]);
    assert.deepStrictEqual(dup, both, "deduped and stable");
    const reversed = activationGuidance(["pal_ast", "pal_impact", "pal_ast"]);
    assert.deepStrictEqual(reversed, both, "stable order regardless of input order");
    assert.deepStrictEqual(activationGuidance(["pal_validate", "pal_status"]), []);
    assert.deepStrictEqual(activationGuidance([]), []);
    assert.deepStrictEqual(activationGuidance(["pal_impact"]), promptGuidelinesFor("pal_impact"));
});

test("Pi extension wires promptGuidelines and immediate activation guidance", () => {
    const source = fs.readFileSync(path.join(__dirname, "..", "pi-extension", "index.ts"), "utf8");
    assert.match(source, /promptGuidelines:\s*promptGuidelines\.length \? promptGuidelines : undefined/);
    assert.match(source, /const guidance = activationGuidance\(names\)/);
    assert.match(source, /Routing:\\n- /);
    assert.match(source, /details:\s*\{\s*activated:\s*names\s*\}/);
});

test("Pi extension stands down when the project .pi/mcp.json serves palsync", () => {
    const source = fs.readFileSync(path.join(__dirname, "..", "pi-extension", "index.ts"), "utf8");
    assert.match(source, /function projectServesPalsync\(cwd: string\): boolean/);
    assert.match(source, /readFileSync\(join\(cwd, "\.pi", "mcp\.json"\), "utf8"\)/);
    assert.match(source, /server\.enabled !== false/);
    const standDown = source.indexOf("if (projectServesPalsync(ctx.cwd))");
    assert.ok(standDown !== -1, "session_start checks the project MCP config");
    assert.ok(standDown < source.indexOf("client = new PalsyncClient(ctx.cwd)"),
        "stand-down must run before the native client starts");
    assert.match(source.slice(standDown, standDown + 400), /sessionId = null;[\s\S]*return;/);
});

test("Pi routing guidance is entrypoint-local and the installer replaces index.ts last", () => {
    const source = fs.readFileSync(path.join(__dirname, "..", "pi-extension", "index.ts"), "utf8");
    assert.match(source, /const TOOL_GUIDELINES/);
    assert.doesNotMatch(source, /promptGuidelinesFor, activationGuidance \} = helpers/);
    assert.deepStrictEqual(registerPi.FILES, ["helpers.js", "tools.json", "index.ts"]);
});

test("Pi installer copies owned extension files idempotently and reports pi-mcp", async () => {
    const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "palsync-pi-home-"));
    const thirdParty = path.join(homeDir, ".pi", "agent", "extensions", "mcp", "index.ts");
    fs.mkdirSync(path.dirname(thirdParty), { recursive: true });
    fs.writeFileSync(thirdParty, "// pi-mcp\n");
    const first = await registerPi.register({ installExtension: true, homeDir });
    const second = await registerPi.register({ installExtension: true, homeDir });
    assert.equal(first.written, true);
    assert.equal(second.written, false);
    assert.equal(first.thirdPartyInstalled, true);
    assert.match(first.collisionGuidance, /lifecycle/);
    for (const file of registerPi.FILES) assert.equal(fs.existsSync(path.join(first.dir, file)), true);
    for (const [file, source] of Object.entries(registerPi.SHARED_SOURCES)) {
        assert.deepStrictEqual(fs.readFileSync(path.join(first.dir, file)), fs.readFileSync(source));
    }
    const installedMetadata = JSON.parse(fs.readFileSync(path.join(first.dir, "tools.json"), "utf8"));
    assert.deepStrictEqual(routeTools("datasets", installedMetadata).sort(),
        ["pal_dataset_query", "pal_sync_datasets"]);
    fs.rmSync(homeDir, { recursive: true, force: true });
});

test("Pi project registration writes palsync + playwright and preserves user servers", async () => {
    const { buildMcpConfig } = require("../src/mcp/register");
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), "palsync-pi-project-"));
    fs.mkdirSync(path.join(ws, ".pi"), { recursive: true });
    fs.writeFileSync(path.join(ws, ".pi", "mcp.json"), JSON.stringify({
        mcpServers: { mine: { command: "my-server", args: ["--flag"] } }
    }));

    const result = await registerPi.registerProject(ws, { chipSessionId: "chip-1" });
    assert.equal(result.filePath, path.join(ws, ".pi", "mcp.json"));
    const written = JSON.parse(fs.readFileSync(result.filePath, "utf8"));
    assert.deepStrictEqual(written.mcpServers.palsync,
        buildMcpConfig(ws, { chipSessionId: "chip-1" }).mcpServers.palsync,
        "palsync entry must match Claude Code's .mcp.json entry, including the Chip session id");
    assert.deepStrictEqual(written.mcpServers.playwright,
        { command: "npx", args: ["-y", "@playwright/mcp@latest", "--headless", "--isolated", "--browser", "chromium"] });
    assert.deepStrictEqual(written.mcpServers.mine, { command: "my-server", args: ["--flag"] },
        "user-configured servers survive registration");
    assert.deepStrictEqual(result.config, written);

    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), "palsync-pi-project-"));
    await registerPi.registerProject(fresh);
    assert.ok(fs.existsSync(path.join(fresh, ".pi", "mcp.json")), "registerProject creates .pi/");

    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(fresh, { recursive: true, force: true });
});
