"use strict";
// Per-agent context injection: Claude/Codex drive palsync via MCP tools (pal_push, …); Pi has no
// MCP, so its AGENTS.md uses the palsync CLI subcommands instead and drops the session-lock framing.
// Pure (writes to a temp dir, no network). Run: npm test.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const ci = require("../src/launcher/contextInject");
const { tmpWorkspace } = require("./helpers");

function generatedFiles(root) {
    const out = [];
    function walk(dir) {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
            const abs = path.join(dir, ent.name);
            if (ent.isDirectory()) walk(abs);
            // path.relative() always uses the native separator (backslash on Windows) - every
            // other path in this codebase is forward-slash-only, and this test's own assertions
            // hardcode forward-slash paths, so normalize here (same fix as src/core/palAst.js's
            // relOf()).
            else out.push(path.relative(root, abs).split(path.sep).join("/"));
        }
    }
    walk(root);
    return out;
}

function fileState(root) {
    return Object.fromEntries(generatedFiles(root).map(rel => {
        const abs = path.join(root, rel);
        const bytes = fs.readFileSync(abs);
        return [rel, {
            sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
            mtimeMs: fs.statSync(abs).mtimeMs
        }];
    }));
}

// Skill frontmatter is deliberately a tiny YAML subset: a flat mapping of scalar values.
// Reject YAML's ambiguous plain-scalar `: ` sequence, which stricter agent parsers reject.
function parseSkillFrontmatter(skill, name) {
    const match = skill.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
    assert.ok(match, `${name} has delimited YAML frontmatter`);
    const parsed = {};
    for (const line of match[1].split(/\r?\n/)) {
        const field = line.match(/^([A-Za-z][A-Za-z0-9_-]*):\s+(.+)$/);
        assert.ok(field, `${name} has a valid frontmatter mapping line: ${line}`);
        const [, key, scalar] = field;
        assert.ok(!Object.hasOwn(parsed, key), `${name} frontmatter has no duplicate ${key}`);
        if (scalar.startsWith('"')) {
            assert.doesNotThrow(() => JSON.parse(scalar), `${name} ${key} is a valid double-quoted YAML scalar`);
            parsed[key] = JSON.parse(scalar);
        } else if (scalar.startsWith("'")) {
            assert.match(scalar, /^'(?:[^']|'')*'$/, `${name} ${key} is a valid single-quoted YAML scalar`);
            parsed[key] = scalar.slice(1, -1).replace(/''/g, "'");
        } else {
            assert.ok(!/:\s/.test(scalar), `${name} ${key} must quote a value containing ': '`);
            parsed[key] = scalar;
        }
    }
    return parsed;
}

test("every bundled skill has strict parseable YAML frontmatter", () => {
    const bundled = path.join(__dirname, "..", "bundled-context", "skills");
    const names = fs.readdirSync(bundled, { withFileTypes: true })
        .filter(e => e.isDirectory() && fs.existsSync(path.join(bundled, e.name, "SKILL.md")))
        .map(e => e.name);
    for (const name of names) {
        const skill = fs.readFileSync(path.join(bundled, name, "SKILL.md"), "utf8");
        const frontmatter = parseSkillFrontmatter(skill, name);
        assert.equal(frontmatter.name, name, `${name} frontmatter name matches its directory`);
        assert.ok(frontmatter.description, `${name} frontmatter has a description`);
    }
});

test("bundled skill frontmatter rejects an unquoted colon-space scalar", () => {
    const invalid = "---\nname: broken\ndescription: Use workflowType: run patterns.\n---\n";
    assert.throws(
        () => parseSkillFrontmatter(invalid, "broken"),
        /must quote a value containing ': '/
    );
});

test("every bundled skill injects, with its references/* assets (bundle dir = source of truth)", async () => {
    const ws = tmpWorkspace();
    await ci.inject(ws, { palName: "Demo", agent: "claude" });
    const skillsDir = path.join(ws, ".claude/skills");
    const bundled = path.join(__dirname, "..", "bundled-context", "skills");
    // Discover the bundle directly off disk — the test must not duplicate the inject logic; it
    // asserts the workspace ends up holding EXACTLY what the bundle ships.
    const names = fs.readdirSync(bundled, { withFileTypes: true })
        .filter(e => e.isDirectory() && fs.existsSync(path.join(bundled, e.name, "SKILL.md")))
        .map(e => e.name);
    assert.ok(!names.some(name => name === "palbuilder-seo" || name.startsWith("seo-") || name === "audithelm-init"),
        "SEO and AuditHelm skills are not in the bundle");
    assert.ok(!fs.existsSync(path.join(skillsDir, "shared", "references", "seo-rules.md")), "shared SEO rules are not injected");
    assert.ok(!fs.existsSync(path.join(skillsDir, "shared", "references", "seo-autofix-classes.md")), "AUTO/HUMAN classes are not injected");
    for (const name of names) {
        assert.ok(fs.existsSync(path.join(skillsDir, name, "SKILL.md")), name + " SKILL.md injected");
        const refsDir = path.join(bundled, name, "references");
        if (fs.existsSync(refsDir)) {
            for (const f of fs.readdirSync(refsDir)) {
                assert.ok(fs.existsSync(path.join(skillsDir, name, "references", f)), name + "/references/" + f + " injected");
            }
        }
    }
    const sharedRefs = path.join(bundled, "shared", "references");
    for (const file of fs.readdirSync(sharedRefs)) {
        assert.ok(fs.existsSync(path.join(skillsDir, "shared", "references", file)),
            "shared/references/" + file + " injected");
    }
    assert.equal(fs.existsSync(path.join(skillsDir, "shared", "SKILL.md")), false,
        "shared assets do not become a discoverable skill");
});

test("Claude pal gets .claude/rules files and palsync never writes the user's CLAUDE.md", async () => {
    const ws = tmpWorkspace();
    await ci.inject(ws, { palName: "Demo", agent: "claude" });
    assert.ok(!fs.existsSync(path.join(ws, "CLAUDE.md")), "no CLAUDE.md is created");
    assert.ok(!fs.existsSync(path.join(ws, "CLAUDE.palsync.md")), "no CLAUDE.palsync.md is created");

    // The always-on doc is an unscoped rules file: coding contract + MCP-flavor etiquette under a stamp.
    const doc = fs.readFileSync(path.join(ws, ".claude/rules/palsync.md"), "utf8");
    assert.ok(/<!--\s*palsync-context v/.test(doc), "owned doc carries a version stamp");
    assert.ok(!/^---/.test(doc), "the always-on doc has no paths: frontmatter");
    assert.ok(doc.includes("Never invent PalBuilder syntax"), "owned doc includes the coding contract");
    assert.ok(!doc.includes("Self-close void elements"), "markup rules are not always-on for Claude");
    assert.ok(doc.includes("`pal_context`"), "owned doc routes sync details through pal_context");
    assert.ok(doc.includes("MCP server"), "owned doc describes the MCP server");
    assert.ok(!doc.includes("`palsync push`"), "Claude flavor must not use CLI subcommands");

    // Markup and code rules are path-scoped, so they load only when Claude touches matching pal files.
    const markup = fs.readFileSync(path.join(ws, ".claude/rules/palsync-markup.md"), "utf8");
    assert.match(markup, /^---\npaths:\n[\s\S]*"fragments\/\*\*"[\s\S]*?\n---\n/, "markup rule is path-scoped");
    assert.match(markup, /Self-close void elements/);
    assert.match(markup, /<!--\s*palsync-context v/, "rule file carries the stamp after its frontmatter");
    const code = fs.readFileSync(path.join(ws, ".claude/rules/palsync-code.md"), "utf8");
    assert.match(code, /^---\npaths:\n[\s\S]*"workflows\/\*\*"[\s\S]*?\n---\n/, "code rule is path-scoped");
    assert.match(code, /Comments say \*why\*/);
    // A Claude pal carries ONLY Claude files — no AGENTS.md / .agents skills.
    assert.ok(!fs.existsSync(path.join(ws, "AGENTS.md")), "Claude pal has no AGENTS.md");
    assert.ok(!fs.existsSync(path.join(ws, ".agents")), "Claude pal has no .agents dir");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("Pi pal carries only AGENTS.md + .agents skills — no CLAUDE files", async () => {
    const ws = tmpWorkspace();
    await ci.inject(ws, { palName: "Demo", agent: "pi" });
    assert.ok(fs.existsSync(path.join(ws, "AGENTS.md")), "Pi gets AGENTS.md");
    assert.ok(fs.existsSync(path.join(ws, ".agents/skills/palbuilder-workflow/SKILL.md")), "Pi skills at .agents/ (workflow)");
    assert.ok(fs.existsSync(path.join(ws, ".agents/skills/palbuilder-realtime/SKILL.md")), "Pi skills at .agents/ (realtime)");
    assert.ok(fs.existsSync(path.join(ws, ".agents/skills/shared/references/exercise-authoring.md")),
        "Pi receives shared companion references");
    // The full doc is inlined in AGENTS.md (no fragile @import), with the stamp + contract.
    const md = fs.readFileSync(path.join(ws, "AGENTS.md"), "utf8");
    assert.ok(/<!--\s*palsync-context v/.test(md), "AGENTS.md carries the stamp");
    assert.ok(md.includes("Never invent PalBuilder syntax"), "AGENTS.md inlines the coding contract");
    assert.ok(md.includes("Self-close void elements") && md.includes("Comments say *why*"),
        "AGENTS.md inlines the path-scoped rules (no rules directory there)");
    assert.ok(!/^paths:/m.test(md), "inlined rules drop their frontmatter");
    assert.ok(!md.includes("@CLAUDE.palsync.md"), "AGENTS.md must not depend on an import");
    // No Claude-owned files.
    assert.ok(!fs.existsSync(path.join(ws, "CLAUDE.palsync.md")), "Pi pal has no CLAUDE.palsync.md");
    assert.ok(!fs.existsSync(path.join(ws, ".claude/skills/palbuilder-backend")), "Pi pal has no .claude skills");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("switching a workspace's agent cleans the other agent's palsync files, keeps user notes", async () => {
    const ws = tmpWorkspace();
    fs.writeFileSync(path.join(ws, "CLAUDE.md"), "# My own notes\n", "utf8");
    await ci.inject(ws, { palName: "Demo", agent: "claude" });           // Claude first
    assert.ok(fs.existsSync(path.join(ws, ".claude/rules/palsync.md")), "claude doc written");
    assert.ok(fs.existsSync(path.join(ws, ".claude/skills/pal-loop")), "claude skills written");
    assert.ok(!fs.existsSync(path.join(ws, ".claude/skills/pal-spec")), "retired pal-spec is not injected");

    await ci.inject(ws, { palName: "Demo", agent: "pi" });               // switch to Pi
    assert.ok(!fs.existsSync(path.join(ws, ".claude/rules/palsync.md")), "owned doc removed on switch");
    assert.ok(!fs.existsSync(path.join(ws, ".claude/skills/pal-loop")), "palsync claude skills pruned on switch");
    assert.ok(!fs.existsSync(path.join(ws, ".claude")), "emptied .claude dir removed on switch");
    assert.ok(fs.existsSync(path.join(ws, "AGENTS.md")), "AGENTS.md written on switch");
    const claudeMd = fs.readFileSync(path.join(ws, "CLAUDE.md"), "utf8");
    assert.ok(claudeMd.includes("# My own notes"), "user's CLAUDE.md notes survive");
    assert.ok(!claudeMd.includes("palsync managed block"), "managed block stripped from CLAUDE.md");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("Claude inject migrates the old CLAUDE.md import layout and leaves user files alone", async () => {
    const ws = tmpWorkspace();
    fs.writeFileSync(path.join(ws, "CLAUDE.md"), "# My own notes\n\n" + ci.BEGIN + "\n@CLAUDE.palsync.md\n" + ci.END + "\n", "utf8");
    fs.writeFileSync(path.join(ws, "CLAUDE.palsync.md"), "<!-- palsync-context v0.0.1 -->\nold", "utf8");
    fs.mkdirSync(path.join(ws, ".claude/rules"), { recursive: true });
    fs.writeFileSync(path.join(ws, ".claude/rules/team.md"), "team rule", "utf8");
    fs.writeFileSync(path.join(ws, ".claude/rules/palsync-retired.md"), "old palsync rule", "utf8");

    await ci.inject(ws, { palName: "Demo", agent: "claude" });
    assert.ok(!fs.existsSync(path.join(ws, "CLAUDE.palsync.md")), "legacy owned doc removed");
    const migrated = fs.readFileSync(path.join(ws, "CLAUDE.md"), "utf8");
    assert.ok(migrated.startsWith("# My own notes\n"), "user notes kept");
    assert.ok(!migrated.includes("palsync managed block") && !migrated.includes("@CLAUDE.palsync.md"),
        "legacy import block stripped");
    assert.ok(!fs.existsSync(path.join(ws, ".claude/rules/palsync-retired.md")), "retired palsync rule pruned");
    assert.equal(fs.readFileSync(path.join(ws, ".claude/rules/team.md"), "utf8"), "team rule", "user rule kept");

    const before = fs.readFileSync(path.join(ws, "CLAUDE.md"), "utf8");
    await ci.inject(ws, { palName: "Demo", agent: "claude" });
    assert.equal(fs.readFileSync(path.join(ws, "CLAUDE.md"), "utf8"), before, "re-inject never touches CLAUDE.md");

    await ci.inject(ws, { palName: "Demo", agent: "pi" });
    assert.equal(fs.readFileSync(path.join(ws, ".claude/rules/team.md"), "utf8"), "team rule",
        "agent switch keeps user rules");
    assert.ok(!fs.existsSync(path.join(ws, ".claude/rules/palsync.md")), "agent switch removes palsync rules");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("contextStatus flags a stale/missing stamp", async () => {
    const ws = tmpWorkspace();
    await ci.inject(ws, { palName: "Demo", agent: "claude" });
    const fresh = await ci.contextStatus(ws);
    assert.equal(fresh.stale, false, "freshly injected workspace is current");
    assert.equal(fresh.version, ci.VERSION);

    fs.writeFileSync(path.join(ws, ".claude/rules/palsync.md"), "<!-- palsync-context v0.0.1 -->\nold", "utf8");
    assert.equal((await ci.contextStatus(ws)).stale, true, "older stamp is stale");

    fs.rmSync(path.join(ws, ".claude/rules/palsync.md"));
    assert.equal((await ci.contextStatus(ws)).present, false, "missing doc reports not present");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("pruneSkills removes retired/owned skills, keeps user skills", async () => {
    const ws = tmpWorkspace();
    await ci.inject(ws, { palName: "Demo", agent: "claude" });
    const skillsDir = path.join(ws, ".claude/skills");
    // simulate a retired skill from an older inject + a user-authored skill
    // pal-spec is NOT here: it is pruned file-by-file on hash match (see the pal-spec test
    // below), never by whole-dir delete, so a customized copy survives.
    const retired = ["design-core", "design-build", "design-system-init"];
    for (const name of retired) {
        fs.mkdirSync(path.join(skillsDir, name), { recursive: true });
        fs.writeFileSync(path.join(skillsDir, name, "SKILL.md"), "old");
    }
    fs.mkdirSync(path.join(skillsDir, "my-team-skill"), { recursive: true });
    fs.writeFileSync(path.join(skillsDir, "my-team-skill/SKILL.md"), "mine");

    const keep = (await ci.bundledSkills()).map(s => s.name);
    const removed = await ci.pruneSkills(ws, ".claude", keep);
    for (const name of retired) {
        assert.ok(removed.includes(name), name + " is pruned");
        assert.ok(!fs.existsSync(path.join(skillsDir, name)), name + " dir removed");
    }
    assert.ok(fs.existsSync(path.join(skillsDir, "my-team-skill")), "user skill is preserved");
    assert.ok(fs.existsSync(path.join(skillsDir, "palbuilder-frontend")), "kept skill survives");
    assert.ok(fs.existsSync(path.join(skillsDir, "shared/references/exercise-authoring.md")),
        "shared companion references survive with the kept skill set");
    fs.rmSync(ws, { recursive: true, force: true });
});

// pal-spec cleanup is hash-only (retiredSkillFiles.json), never a whole-dir delete: a shipped
// copy is pruned on setup, but a file the user customized — and any user-added file beside it —
// must survive. Uses the real retired list, so it needs the checked-in hashes, not fixtures.
test("a shipped pal-spec copy is pruned on setup; a customized copy survives", async () => {
    const retired = ci.RETIRED_SKILL_FILES["pal-spec/SKILL.md"];
    assert.ok(Array.isArray(retired) && retired.length, "pal-spec/SKILL.md is in the retired list");

    // Shipped bytes: the last committed pal-spec/SKILL.md, read by path from git history.
    const repo = path.join(__dirname, "..");
    const skillPath = "bundled-context/skills/pal-spec/SKILL.md";
    const { execFileSync } = require("node:child_process");
    const deletedIn = execFileSync("git", ["log", "-1", "--format=%H", "--diff-filter=D", "--", skillPath],
        { cwd: repo, encoding: "utf8" }).trim();
    assert.ok(deletedIn, "git history must show the pal-spec deletion");
    const shippedBytes = execFileSync("git", ["show", deletedIn + "^:" + skillPath], { cwd: repo });

    // Seed BEFORE inject: a shipped copy is pruned by inject itself (no direct prune call).
    const ws = tmpWorkspace();
    const specDir = path.join(ws, ".claude/skills/pal-spec");
    fs.mkdirSync(specDir, { recursive: true });
    fs.writeFileSync(path.join(specDir, "SKILL.md"), shippedBytes);
    const result = await ci.inject(ws, { palName: "Demo", agent: "claude" });
    assert.ok(result.prunedRetiredFiles.includes("pal-spec/SKILL.md"),
        "shipped pal-spec copy is pruned by inject");
    assert.ok(!fs.existsSync(path.join(specDir, "SKILL.md")), "shipped pal-spec file removed");
    assert.ok(!fs.existsSync(specDir), "emptied pal-spec dir removed");
    fs.rmSync(ws, { recursive: true, force: true });

    // Customized bytes + a user-added extra file, seeded before inject: both survive inject.
    const ws2 = tmpWorkspace();
    const specDir2 = path.join(ws2, ".claude/skills/pal-spec");
    fs.mkdirSync(specDir2, { recursive: true });
    fs.writeFileSync(path.join(specDir2, "SKILL.md"), "# my customized pal-spec\n");
    fs.writeFileSync(path.join(specDir2, "team-notes.md"), "team notes\n");
    const result2 = await ci.inject(ws2, { palName: "Demo", agent: "claude" });
    assert.ok(!result2.prunedRetiredFiles.includes("pal-spec/SKILL.md"),
        "customized pal-spec copy is kept by inject");
    assert.equal(fs.readFileSync(path.join(specDir2, "SKILL.md"), "utf8"),
        "# my customized pal-spec\n");
    assert.equal(fs.readFileSync(path.join(specDir2, "team-notes.md"), "utf8"), "team notes\n",
        "user-added file beside pal-spec survives inject");
    fs.rmSync(ws2, { recursive: true, force: true });
});

test("agent switch prunes shipped retired files in the inactive root; customized copies survive", async () => {
    const retired = ci.RETIRED_SKILL_FILES["pal-spec/SKILL.md"];
    assert.ok(Array.isArray(retired) && retired.length, "pal-spec/SKILL.md is in the retired list");
    const repo = path.join(__dirname, "..");
    const skillPath = "bundled-context/skills/pal-spec/SKILL.md";
    const { execFileSync } = require("node:child_process");
    const deletedIn = execFileSync("git", ["log", "-1", "--format=%H", "--diff-filter=D", "--", skillPath],
        { cwd: repo, encoding: "utf8" }).trim();
    assert.ok(deletedIn, "git history must show the pal-spec deletion");
    const shippedBytes = execFileSync("git", ["show", deletedIn + "^:" + skillPath], { cwd: repo });

    // Shipped copy in the INACTIVE root (.claude) while switching to Pi: pruned by hash.
    const ws = tmpWorkspace();
    const inactiveDir = path.join(ws, ".claude/skills/pal-spec");
    fs.mkdirSync(inactiveDir, { recursive: true });
    fs.writeFileSync(path.join(inactiveDir, "SKILL.md"), shippedBytes);
    const result = await ci.inject(ws, { palName: "Demo", agent: "pi" });
    assert.ok(result.prunedInactiveRetiredFiles.includes("pal-spec/SKILL.md"),
        "shipped retired file in the inactive root is pruned on switch");
    assert.ok(!fs.existsSync(path.join(inactiveDir, "SKILL.md")),
        "shipped pal-spec file removed from the inactive root");
    fs.rmSync(ws, { recursive: true, force: true });

    // Customized copy + extra file in the inactive root: both survive the switch.
    const ws2 = tmpWorkspace();
    const inactiveDir2 = path.join(ws2, ".claude/skills/pal-spec");
    fs.mkdirSync(inactiveDir2, { recursive: true });
    fs.writeFileSync(path.join(inactiveDir2, "SKILL.md"), "# my customized pal-spec\n");
    fs.writeFileSync(path.join(inactiveDir2, "team-notes.md"), "team notes\n");
    const result2 = await ci.inject(ws2, { palName: "Demo", agent: "pi" });
    assert.ok(!result2.prunedInactiveRetiredFiles.includes("pal-spec/SKILL.md"),
        "customized retired file in the inactive root is kept on switch");
    assert.equal(fs.readFileSync(path.join(inactiveDir2, "SKILL.md"), "utf8"),
        "# my customized pal-spec\n");
    assert.equal(fs.readFileSync(path.join(inactiveDir2, "team-notes.md"), "utf8"), "team notes\n",
        "user-added file in the inactive root survives the switch");
    fs.rmSync(ws2, { recursive: true, force: true });
});

test("OpenCode pal carries AGENTS.md + .agents skills + slash commands, MCP flavor", async () => {
    const ws = tmpWorkspace();
    await ci.inject(ws, { palName: "Demo", agent: "opencode" });
    assert.ok(fs.existsSync(path.join(ws, "AGENTS.md")), "OpenCode gets AGENTS.md");
    assert.ok(fs.existsSync(path.join(ws, ".agents/skills/palbuilder-workflow/SKILL.md")), "OpenCode skills at .agents/");
    const palLoopCommand = fs.readFileSync(path.join(ws, ".opencode/commands/pal-loop.md"), "utf8");
    assert.ok(palLoopCommand.includes(ci.OPENCODE_COMMAND_MARKER), "OpenCode /pal-loop command is palsync-managed");
    assert.ok(palLoopCommand.includes("load `pal-loop`"), "OpenCode /pal-loop command loads the matching skill");
    assert.ok(palLoopCommand.includes("$ARGUMENTS"), "OpenCode command forwards additional user input");
    const md = fs.readFileSync(path.join(ws, "AGENTS.md"), "utf8");
    assert.ok(md.includes("`pal_context`"), "OpenCode AGENTS.md routes sync details through pal_context");
    assert.ok(!md.includes("`palsync push`"), "OpenCode flavor must not use CLI subcommands");
    assert.ok(md.includes("locked for your session"), "OpenCode locks for the session like Codex, not per-command");
    assert.ok(!fs.existsSync(path.join(ws, "CLAUDE.palsync.md")), "OpenCode pal has no CLAUDE.palsync.md");
    assert.ok(!fs.existsSync(path.join(ws, ".claude/skills/palbuilder-backend")), "OpenCode pal has no .claude skills");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("OpenCode creates a slash command for every bundled skill", async () => {
    const ws = tmpWorkspace();
    const skills = await ci.bundledSkills();
    const result = await ci.inject(ws, { palName: "Demo", agent: "opencode" });
    assert.deepStrictEqual(result.openCodeCommands.skipped, []);
    for (const skill of skills) {
        assert.ok(fs.existsSync(path.join(ws, ".opencode/commands", skill.name + ".md")),
            "/" + skill.name + " command exists");
    }
    fs.rmSync(ws, { recursive: true, force: true });
});

test("OpenCode command sync preserves user commands and prunes only stale managed commands", async () => {
    const ws = tmpWorkspace({
        ".opencode/commands/pal-loop.md": "---\ndescription: My command\n---\nDo my custom thing.\n",
        ".opencode/commands/team-command.md": "Team-owned command\n",
        ".opencode/commands/retired.md": ci.OPENCODE_COMMAND_MARKER + "\nold\n"
    });
    const result = await ci.inject(ws, { palName: "Demo", agent: "opencode" });
    assert.ok(result.openCodeCommands.skipped.includes("pal-loop"), "colliding user command is reported and preserved");
    assert.equal(fs.readFileSync(path.join(ws, ".opencode/commands/pal-loop.md"), "utf8").includes("My command"), true);
    assert.ok(fs.existsSync(path.join(ws, ".opencode/commands/team-command.md")), "unrelated user command survives");
    assert.ok(!fs.existsSync(path.join(ws, ".opencode/commands/retired.md")), "stale managed command is pruned");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("switching away from OpenCode removes only palsync-managed slash commands", async () => {
    const ws = tmpWorkspace({ ".opencode/commands/team-command.md": "Team-owned command\n" });
    await ci.inject(ws, { palName: "Demo", agent: "opencode" });
    assert.ok(fs.existsSync(path.join(ws, ".opencode/commands/pal-loop.md")));
    await ci.inject(ws, { palName: "Demo", agent: "codex" });
    assert.ok(!fs.existsSync(path.join(ws, ".opencode/commands/pal-loop.md")), "managed command removed");
    assert.ok(fs.existsSync(path.join(ws, ".opencode/commands/team-command.md")), "user command preserved");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("every injected flavor routes sync details through pal_context", async () => {
    for (const opts of [
        { skillsDir: ".claude/skills" },
        { skillsDir: ".agents/skills" },
    ]) {
        const doc = await ci.buildPalsyncDoc("Demo", opts);
        assert.match(doc, /\*\*Before any sync, file-creation, or dataset operation, call `pal_context`\.\*\*/,
            "callout must appear in every flavor");
        assert.match(doc, /`section:"sync-workflow"`,\s+`section:"creating-files"`,\s+or\s+`section:"datasets"`/,
            "callout must name the loadable sections");
        assert.ok(doc.includes("detailed sync, file, and dataset rules"), "callout identifies the on-demand contract's coverage");
        assert.match(doc, /Markup\/browser UI → `palbuilder-frontend` \(its CSS rule and UI bar\)/,
            "the UI skill route is stated once, in the contract");
        assert.equal(doc.split("UI bar").length - 1, 1, "the UI skill route is not repeated in the sync section");
        assert.doesNotMatch(doc, /ui-quality\.md/, "the retired ui-quality reference is not injected");
        assert.match(doc, /\*\*Default: `pal-fix`, the direct method\*\*/, "direct method is the default route");
        assert.match(doc, /`pal-loop` \(written spec\.json\) is optional/, "a written spec is opt-in");
        assert.match(doc, /Push is a verify step, never a separate approval/);
        assert.match(doc, /push it with `pal_push` right away — do not ask first/);
        assert.match(doc, /Local-only changes are not\s*\n?\s*a shipped Pal/);
        assert.doesNotMatch(doc, /offer to push it/i, "push is never an offer-first step");
        assert.match(doc, /Verify in proportion to the change/);
        assert.match(doc, /PalSync: Standard checks · Final review: Ask/,
            "every flavor states the saved verification/review policy");
        assert.match(doc, /shared\/references\/verification\.md/, "every flavor points at the one policy");
        assert.ok(!doc.includes("owning bundled skill references"), "no flavor may redirect pal_context to skill files");
    }
});

test("Pi gets the same pal_* tool contract as other harnesses, remapped for MCP + codemode", async () => {
    const ws = tmpWorkspace();
    await ci.inject(ws, { palName: "Demo", agent: "pi" });
    const md = fs.readFileSync(path.join(ws, "AGENTS.md"), "utf8");
    assert.ok(md.includes("`pal_context`"), "Pi routes sync details through pal_context");
    assert.ok(md.includes("locked for your session"), "Pi's MCP server holds the session lock like every harness");
    assert.ok(!/palsync CLI; locks are per-command/.test(md), "Pi must not be told to drive palsync through the shell");
    assert.ok(fs.existsSync(path.join(ws, ".agents/skills/palbuilder-workflow/SKILL.md")), "Pi gets skills at .agents/");
    // Pi-only block: names the actual tool ids and the codemode calling convention.
    assert.match(md, /`\.pi\/mcp\.json`/, "Pi doc names the project MCP config");
    assert.match(md, /`mcp__palsync__pal_\*`/, "Pi doc states the MCP tool-name prefix");
    assert.match(md, /`codemode` tool/);
    assert.match(md, /tools\.mcp__palsync__pal_validate\(\{\.\.\.\}\)/);
    assert.match(md, /`mcp__playwright__browser_\*`/);
    assert.match(md, /searchTools\(\)/);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("the Pi codemode block appears only in Pi's AGENTS.md", async () => {
    const ws = tmpWorkspace();
    await ci.inject(ws, { palName: "Demo", agent: "codex" });
    const md = fs.readFileSync(path.join(ws, "AGENTS.md"), "utf8");
    assert.ok(!md.includes("mcp__palsync__"), "Codex doc must not carry Pi's MCP naming");
    assert.ok(!md.includes("codemode"), "Codex doc must not mention codemode");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("Codex/OpenCode/Pi always-on contract references .agents/skills and warns against raw-reading skill files", async () => {
    const doc = await ci.buildPalsyncDoc("Demo", { skillsDir: ".agents/skills" });
    assert.ok(doc.includes(".agents/skills"), "contract should reference .agents/skills");
    assert.ok(!doc.includes(".claude/skills"), "contract must not reference .claude/skills");
    assert.ok(doc.includes("never also Read/cat files under `.agents/skills/`"), "non-Claude contract warns against raw-reading skill files");
    const claudeDoc = await ci.buildPalsyncDoc("Demo", { skillsDir: ".claude/skills" });
    assert.ok(!claudeDoc.includes("Read/cat"), "Claude's skill tool needs no raw-read warning");
});

test("markup-rule fragment routing agrees with the frontend skill", () => {
    const contract = fs.readFileSync(path.join(__dirname, "..", "bundled-context", "rules", "markup.md"), "utf8");
    const frontend = fs.readFileSync(path.join(__dirname, "..", "bundled-context", "skills", "palbuilder-frontend", "SKILL.md"), "utf8");
    for (const guidance of [contract, frontend]) {
        assert.match(guidance, /(?:fragments? (?:cannot contain|with)|Never put `<script>` inside) (?:a )?(?:fragment|`<script>`)/i);
        assert.match(guidance, /scripts\/\*\.js/);
    }
    assert.match(contract, /load it from the page/i);
    assert.match(frontend, /load(?:ed)? (?:it )?once from the (?:page|PAGE)/);
    assert.doesNotMatch(contract, /put init JS directly at the bottom of the fragment/i);
});

test("on-demand sync details route UI skills while leaving verification to the active policy", () => {
    {
        const doc = ci.syncDetails();
        assert.match(doc, /Standard uses one[\s\S]*Thorough adds the desktop\/mobile pair/);
        assert.doesNotMatch(doc, /render desktop and mobile/i,
            "the injected contract must not override Standard with a two-viewport suite");
        assert.match(doc, /verification plan calls for compile proof/);
        assert.match(doc, /verification plan calls for behavior proof/);
        assert.match(doc, /`designAudit`/);
    }
});

test("on-demand exercise guidance covers the delete-absent rule", async () => {
    const doc = ci.syncDetails();
    assert.match(doc, /after a delete put the deleted name in `absent`/);
    assert.match(doc, /`palsync completion check` reports whether the work is complete/);
});

test("on-demand shell rule allows every offline helper the skills require", () => {
    const doc = ci.syncDetails();
    for (const helper of ["`palsync spec lint`", "`completion check`", "`review brief`/`review check`",
        "`verify`", "`doctor`"]) {
        assert.ok(doc.includes(helper), "shell rule must allow " + helper);
    }
    assert.ok(!doc.includes("The ONLY shell exceptions"), "the rule must not forbid helpers the skills tell the agent to run");
    assert.ok(!doc.includes("Anti-patterns"), "no pointer to a contract section that does not exist");
    assert.ok(!doc.includes("`palsync lock`"), "no pointer to a CLI subcommand that does not exist");
});

test("on-demand file guidance requires a fragment stub and distinguishes DataViews from tables", async () => {
    {
        const doc = ci.syncDetails();
        assert.match(doc, /<c:ignore xmlns:c="contractpal"><\/c:ignore>/);
        assert.match(doc, /Fragment content is missing/);
        assert.match(doc, /DataView is a read-only join\/read model, not a table/);
        assert.match(doc, /provisions DataSet tables only/);
        assert.match(doc, /DataViews stay PalBuilder-created/);
        assert.match(doc, /`pal_data_set`\/`pal_datalist_set`/, "Data/DataList entries are created with their tools, not described as PalBuilder-only");
    }
});

test("inject() carries the bundled routing contract into OpenCode/Codex/Pi AGENTS.md", async () => {
    for (const agent of ["codex", "opencode", "pi"]) {
        const ws = tmpWorkspace();
        await ci.inject(ws, { palName: "Demo", agent });
        const md = fs.readFileSync(path.join(ws, "AGENTS.md"), "utf8");
        assert.match(md, /Load every skill the task touches\./);
        assert.match(md, /Markup\/browser UI → `palbuilder-frontend`/);
        assert.match(md, /Manifest\/structure\/restricted workflow-JS questions → `palbuilder-core`/);
        fs.rmSync(ws, { recursive: true, force: true });
    }
});

test("identical injects preserve bytes, hashes, and mtimes", async () => {
    const ws = tmpWorkspace();
    await ci.inject(ws, { palName: "Demo", agent: "opencode" });
    const first = fileState(ws);
    await new Promise(resolve => setTimeout(resolve, 20));
    await ci.inject(ws, { palName: "Demo", agent: "opencode" });
    assert.deepStrictEqual(fileState(ws), first);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("changing only the pal name changes only the sync manifest section", async () => {
    const ws = tmpWorkspace();
    await ci.inject(ws, { palName: "Alpha", agent: "codex" });
    const first = fileState(ws);
    await ci.inject(ws, { palName: "Beta", agent: "codex" });
    const second = fileState(ws);
    const changed = Object.keys(second).filter(rel => !first[rel] || second[rel].sha256 !== first[rel].sha256);
    assert.deepStrictEqual(changed, [".palsync/context-manifest.json", ".palsync/context-manifest.prev.json", ".palsync.usage.json", "AGENTS.md"]);
    const previous = JSON.parse(fs.readFileSync(path.join(ws, ".palsync/context-manifest.prev.json"), "utf8"));
    const current = JSON.parse(fs.readFileSync(path.join(ws, ".palsync/context-manifest.json"), "utf8"));
    const sectionChanges = current.sections.filter((item, index) => item.sha256 !== previous.sections[index].sha256).map(item => item.name);
    assert.deepStrictEqual(sectionChanges, ["sync-section"]);
    const doc = fs.readFileSync(path.join(ws, "AGENTS.md"), "utf8");
    assert.match(doc, /This pal \(\*\*Beta\*\*\) is connected/);
    fs.rmSync(ws, { recursive: true, force: true });
});
