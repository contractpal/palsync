"use strict";
// Retired skill FILE pruning: palsync once shipped files it later deleted from the bundle
// (pal-loop/references/verify-ladder.md, palbuilder-frontend/references/ui-quality.md, …).
// Old workspaces keep them forever because copySkillSet only writes and pruneSkills only
// removes whole retired skill dirs. pruneRetiredSkillFiles deletes a workspace copy only
// when its path is in retiredSkillFiles.json, it is absent from the current bundle, and its
// sha256 is a version palsync actually shipped — an edited copy always survives.
// Pure (temp dirs + local git history for the staleness guard). Run: npm test.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const ci = require("../src/launcher/contextInject");
const { tmpWorkspace } = require("./helpers");

const ROOT = path.join(__dirname, "..");
const RETIRED = ci.RETIRED_SKILL_FILES;
// A still-shipped skill with retired files under it: the exact case that motivated this.
const REL = "pal-loop/references/verify-ladder.md";

function sha256(buf) { return crypto.createHash("sha256").update(buf).digest("hex"); }

// Bytes palsync actually shipped at REL in some past commit (the first one `git show` can
// read — the newest commit on the path is the deletion, where it does not exist).
function shippedBytes(rel) {
    const full = "bundled-context/skills/" + rel;
    const commits = execFileSync("git", ["log", "--no-renames", "--format=%H", "--", full],
        { cwd: ROOT, encoding: "utf8" }).split("\n").filter(Boolean);
    for (const sha of commits) {
        try {
            return execFileSync("git", ["show", sha + ":" + full],
                { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"] });
        } catch (e) { /* path absent at this commit — try the next */ }
    }
    return null;
}

test("a retired file with exact shipped bytes is removed on setup", async () => {
    const bytes = shippedBytes(REL);
    assert.ok(bytes, "git history must hold a shipped version of " + REL);
    assert.ok(RETIRED[REL].includes(sha256(bytes)), "shipped bytes hash to a listed sha256");

    const ws = tmpWorkspace({ [".claude/skills/" + REL]: bytes });
    const result = await ci.inject(ws, { palName: "Demo", agent: "claude" });
    assert.ok(!fs.existsSync(path.join(ws, ".claude/skills", REL)), "stale shipped copy removed");
    assert.ok(result.prunedRetiredFiles.includes(REL), "removal reported in prunedRetiredFiles");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("the same retired path with edited bytes is kept", async () => {
    const ws = tmpWorkspace({ [".claude/skills/" + REL]: "# my edited ladder\n" });
    const result = await ci.inject(ws, { palName: "Demo", agent: "claude" });
    assert.ok(fs.existsSync(path.join(ws, ".claude/skills", REL)), "edited copy kept");
    assert.equal(fs.readFileSync(path.join(ws, ".claude/skills", REL), "utf8"), "# my edited ladder\n");
    assert.ok(!result.prunedRetiredFiles.includes(REL), "edited copy not reported as pruned");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("an unrelated user file beside retired files is kept", async () => {
    const ws = tmpWorkspace({
        [".claude/skills/" + REL]: shippedBytes(REL),
        ".claude/skills/pal-loop/references/team-notes.md": "team notes\n"
    });
    await ci.inject(ws, { palName: "Demo", agent: "claude" });
    assert.ok(!fs.existsSync(path.join(ws, ".claude/skills", REL)), "retired copy removed");
    assert.equal(fs.readFileSync(path.join(ws, ".claude/skills/pal-loop/references/team-notes.md"), "utf8"),
        "team notes\n", "user file in the same directory survives");
    assert.ok(fs.existsSync(path.join(ws, ".claude/skills/pal-loop/references")),
        "non-empty references dir is not removed");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("every key in the retired list is absent from the current bundle", async () => {
    const skills = await ci.bundledSkills();
    const current = new Set();
    for (const s of skills) {
        current.add(s.name + "/SKILL.md");
        for (const asset of (s.assets || [])) current.add(s.name + "/" + asset);
    }
    const sharedDir = path.join(ci.BUNDLE_DIR, "skills", "shared", "references");
    for (const f of fs.readdirSync(sharedDir)) current.add("shared/references/" + f);
    for (const rel of Object.keys(RETIRED)) {
        assert.ok(!current.has(rel), rel + " must not be in the current bundle");
        assert.ok(RETIRED[rel].length > 0, rel + " must list at least one shipped sha256");
        for (const hash of RETIRED[rel]) assert.match(hash, /^[0-9a-f]{64}$/, rel + " hash is sha256 hex");
    }
    assert.ok(RETIRED["pal-loop/references/verify-ladder.md"], "verify-ladder is a retired key");
    assert.ok(RETIRED["palbuilder-frontend/references/ui-quality.md"], "ui-quality is a retired key");
});

// Staleness guard: the checked-in JSON must match a fresh generation from git history, so a
// future skill trim that forgets to regenerate fails here. Needs full history; the CI
// checkout sets fetch-depth: 0 for this. Skip (not fail) on a shallow clone or no git.
test("retiredSkillFiles.json matches a fresh generation from git history", (t) => {
    let shallow;
    try {
        shallow = execFileSync("git", ["rev-parse", "--is-shallow-repository"],
            { cwd: ROOT, encoding: "utf8" }).trim();
    } catch (e) {
        t.skip("git unavailable: cannot regenerate retiredSkillFiles.json");
        return;
    }
    if (shallow === "true") {
        t.skip("shallow checkout: full git history unavailable for --check (CI uses fetch-depth: 0)");
        return;
    }
    execFileSync("node", [path.join(ROOT, "scripts", "generate-retired-skill-files.js"), "--check"],
        { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
});
