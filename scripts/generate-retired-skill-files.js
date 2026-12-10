#!/usr/bin/env node
"use strict";

// Generate src/launcher/retiredSkillFiles.json from git history.
//
// A file palsync once shipped under bundled-context/skills/ and later deleted (or renamed away)
// can linger in old workspaces forever: copySkillSet only writes, and pruneSkills only removes
// whole retired skill directories. This list records, for every such path, the sha256 of every
// version palsync ever shipped at that path. contextInject's pruneRetiredSkillFiles deletes a
// workspace copy only when its path is listed here, its bytes hash to a listed sha256, and the
// path is absent from the current bundle — so an edited copy is never deleted.
//
// Run: node scripts/generate-retired-skill-files.js [--check]
// --check exits non-zero if the checked-in JSON differs from a fresh generation. A test runs
// --check so a future skill trim that forgets to regenerate fails CI instead of leaving
// workspaces stale. Needs full git history; skipped by the test on a shallow checkout.

const { execFileSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const OUT = path.join(ROOT, "src", "launcher", "retiredSkillFiles.json");
const SKILLS_PREFIX = "bundled-context/skills/";

function sha256(buf) { return crypto.createHash("sha256").update(buf).digest("hex"); }

function git(args) {
    return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function gitBuffer(args) {
    // stdio pipe: a commit where the path does not exist prints "fatal: path ... does not
    // exist" to stderr; that is the expected skip case, so swallow stderr instead of
    // flooding the console.
    return execFileSync("git", args, { cwd: ROOT, maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
}

// Every path ever deleted under the skills bundle (no-renames: a renamed file counts as deleted
// at its old path), minus paths that exist in the current bundle. --diff-merges=first-parent
// lists deletions a merge commit brought in, which plain `git log` diffs skip.
function retiredPaths() {
    const log = git(["log", "--no-renames", "--diff-filter=D", "--diff-merges=first-parent", "--name-only", "--format=", "--", SKILLS_PREFIX]);
    const current = new Set(git(["ls-files", "--", SKILLS_PREFIX]).split("\n").filter(Boolean));
    const deleted = new Set();
    for (const line of log.split("\n")) {
        const p = line.trim();
        if (!p || !p.startsWith(SKILLS_PREFIX)) continue;
        if (current.has(p)) continue;
        deleted.add(p);
    }
    return [...deleted].sort();
}

// Every distinct sha256 palsync ever shipped at `fullPath` (repo-relative). A commit where the
// path does not exist (the deletion commit itself, or commits before it was added) is skipped:
// `git show` fails there.
function shippedHashes(fullPath) {
    // --follow NOT used: identical to the deleted-path listing above, renames are not followed.
    // --no-renames keeps this consistent: `git show <sha>:<path>` at a pre-rename commit still
    // yields the old bytes, which is exactly the version a stale workspace may hold.
    const commits = git(["log", "--no-renames", "--format=%H", "--", fullPath]).split("\n").filter(Boolean);
    const hashes = new Set();
    for (const sha of commits) {
        let buf;
        try { buf = gitBuffer(["show", sha + ":" + fullPath]); }
        catch (e) { continue; }
        hashes.add(sha256(buf));
    }
    return [...hashes].sort();
}

function generate() {
    const out = {};
    for (const fullPath of retiredPaths()) {
        const hashes = shippedHashes(fullPath);
        if (!hashes.length) continue;
        out[fullPath.slice(SKILLS_PREFIX.length)] = hashes;
    }
    // Sorted keys, stable hashes, 2-space indent, trailing newline: the diff is the review.
    const sorted = {};
    for (const key of Object.keys(out).sort()) sorted[key] = out[key];
    return JSON.stringify(sorted, null, 2) + "\n";
}

function main() {
    const check = process.argv.includes("--check");
    const fresh = generate();
    if (check) {
        let existing = "";
        try { existing = fs.readFileSync(OUT, "utf8"); } catch (e) { /* missing counts as stale */ }
        if (existing !== fresh) {
            console.error("retiredSkillFiles.json is stale; regenerate with: node scripts/generate-retired-skill-files.js");
            process.exit(1);
        }
        console.log("retiredSkillFiles.json is up to date");
        return;
    }
    fs.writeFileSync(OUT, fresh);
    const count = Object.keys(JSON.parse(fresh)).length;
    console.log("wrote " + OUT + " (" + count + " retired paths)");
}

if (require.main === module) main();
module.exports = { generate };
