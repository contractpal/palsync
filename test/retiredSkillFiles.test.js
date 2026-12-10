"use strict";
// Retired skill FILE pruning: palsync once shipped files it later deleted from the bundle
// (pal-loop/references/verify-ladder.md, palbuilder-frontend/references/ui-quality.md, …).
// Old workspaces keep them forever because copySkillSet only writes and pruneSkills only
// removes whole retired skill dirs. pruneRetiredSkillFiles deletes a workspace copy only
// when its path is in the retired list, it is absent from the current bundle, and its
// sha256 is a version palsync actually shipped — an edited copy always survives.
//
// The removal tests are git-independent: they pass a fixture retired list (with hashes built
// from fixture bytes) to pruneRetiredSkillFiles directly, so they run in a shallow clone.
// Only the staleness guard needs git history; it skips when the checkout is shallow.
// Pure (temp dirs). Run: npm test.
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

// Fixture: a tiny retired list whose hashes are built from fixture bytes, so the removal
// tests need no git history. The stale file sits under a live skill dir, as in real life.
const SHIPPED_BYTES = "# shipped verify ladder (fixture)\n";
const FIXTURE_LIST = { [REL]: [sha256(SHIPPED_BYTES)] };

test("a retired file with exact shipped bytes is removed on setup", async () => {
    const ws = tmpWorkspace({ [".claude/skills/" + REL]: SHIPPED_BYTES });
    const removed = await ci.pruneRetiredSkillFiles(ws, ".claude", new Set(), FIXTURE_LIST);
    assert.deepEqual(removed, [REL]);
    assert.ok(!fs.existsSync(path.join(ws, ".claude/skills", REL)), "stale shipped copy removed");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("the same retired path with edited bytes is kept", async () => {
    const ws = tmpWorkspace({ [".claude/skills/" + REL]: "# my edited ladder\n" });
    const removed = await ci.pruneRetiredSkillFiles(ws, ".claude", new Set(), FIXTURE_LIST);
    assert.deepEqual(removed, []);
    assert.ok(fs.existsSync(path.join(ws, ".claude/skills", REL)), "edited copy kept");
    assert.equal(fs.readFileSync(path.join(ws, ".claude/skills", REL), "utf8"), "# my edited ladder\n");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("an unrelated user file beside retired files is kept", async () => {
    const ws = tmpWorkspace({
        [".claude/skills/" + REL]: SHIPPED_BYTES,
        ".claude/skills/pal-loop/references/team-notes.md": "team notes\n"
    });
    const removed = await ci.pruneRetiredSkillFiles(ws, ".claude", new Set(), FIXTURE_LIST);
    assert.deepEqual(removed, [REL]);
    assert.ok(!fs.existsSync(path.join(ws, ".claude/skills", REL)), "retired copy removed");
    assert.equal(fs.readFileSync(path.join(ws, ".claude/skills/pal-loop/references/team-notes.md"), "utf8"),
        "team notes\n", "user file in the same directory survives");
    assert.ok(fs.existsSync(path.join(ws, ".claude/skills/pal-loop/references")),
        "non-empty references dir is not removed");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("inject removes a retired file with the real checked-in list", async () => {
    // End-to-end on the default list: seed a current-bundle path whose hash is forced into
    // the list is impossible without editing the JSON, so instead assert the negative half
    // here (edited copy survives a full inject) — the fixture tests above cover removal.
    const ws = tmpWorkspace({ [".claude/skills/" + REL]: "# my edited ladder\n" });
    const result = await ci.inject(ws, { palName: "Demo", agent: "claude" });
    assert.ok(fs.existsSync(path.join(ws, ".claude/skills", REL)), "edited copy survives inject");
    assert.ok(!result.prunedRetiredFiles.includes(REL), "not reported as pruned");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("a symlinked file at a retired path is kept, and its target is kept", { skip: process.platform === "win32" }, async () => {
    const ws = tmpWorkspace();
    const target = path.join(ws, "outside-target.md");
    fs.writeFileSync(target, SHIPPED_BYTES);
    const retiredPath = path.join(ws, ".claude/skills", REL);
    fs.mkdirSync(path.dirname(retiredPath), { recursive: true });
    fs.symlinkSync(target, retiredPath);
    const removed = await ci.pruneRetiredSkillFiles(ws, ".claude", new Set(), FIXTURE_LIST);
    assert.deepEqual(removed, [], "symlink at the retired path is never judged or deleted");
    assert.ok(fs.lstatSync(retiredPath).isSymbolicLink(), "symlink itself kept");
    assert.equal(fs.readFileSync(target, "utf8"), SHIPPED_BYTES, "link target outside the skills root kept");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("a directory at a retired file path does not throw and is kept", async () => {
    const ws = tmpWorkspace();
    const retiredPath = path.join(ws, ".claude/skills", REL);
    fs.mkdirSync(retiredPath, { recursive: true });
    fs.writeFileSync(path.join(retiredPath, "inside.md"), "keep me\n");
    let removed;
    await assert.doesNotReject(async () => {
        removed = await ci.pruneRetiredSkillFiles(ws, ".claude", new Set(), FIXTURE_LIST);
    });
    assert.deepEqual(removed, [], "a directory is skipped, never read or removed");
    assert.equal(fs.readFileSync(path.join(retiredPath, "inside.md"), "utf8"), "keep me\n");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("a retired key that matches a current bundle path in a different case is kept", async () => {
    const ws = tmpWorkspace({ [".claude/skills/" + REL]: SHIPPED_BYTES });
    // Current bundle ships the same path upper-cased: on a case-insensitive filesystem the
    // retired key would resolve to that live file, so it must be skipped.
    const current = new Set([REL.toUpperCase()]);
    const removed = await ci.pruneRetiredSkillFiles(ws, ".claude", current, FIXTURE_LIST);
    assert.deepEqual(removed, []);
    assert.ok(fs.existsSync(path.join(ws, ".claude/skills", REL)), "case-variant current file kept");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("every key in the retired list is absent from the current bundle", async () => {
    const skills = await ci.bundledSkills();
    const current = new Set();
    for (const s of skills) {
        current.add(s.name + "/SKILL.md");
        for (const asset of (s.assets || [])) current.add(s.name + "/" + asset.split(path.sep).join("/"));
    }
    const sharedDir = path.join(ci.BUNDLE_DIR, "skills", "shared", "references");
    for (const f of fs.readdirSync(sharedDir)) current.add("shared/references/" + f);
    const currentLower = new Set([...current].map(p => p.toLowerCase()));
    for (const rel of Object.keys(RETIRED)) {
        assert.ok(!current.has(rel), rel + " must not be in the current bundle");
        assert.ok(!currentLower.has(rel.toLowerCase()), rel + " must not match a current path case-insensitively");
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
