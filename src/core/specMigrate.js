"use strict";
// GOAL.md -> spec.json migration (one-shot, run by `palsync spec migrate`). Reuses parseGoal so
// check ids and scripts — and therefore their digests and existing evidence — carry over verbatim.
// GOAL.md is never deleted; spec.json must not already exist.
const fs = require("fs");
const path = require("path");
const { parseGoal, GOAL_FILE } = require("./goal");
const { SPEC_FILE, parseSpec } = require("./spec");

function sectionLines(lines, heading) {
    const start = lines.findIndex(line => new RegExp("^##\\s+" + heading + "\\s*$", "i").test(line));
    if (start === -1) return [];
    const out = [];
    for (let i = start + 1; i < lines.length; i++) {
        if (/^##\s+/.test(lines[i])) break;
        out.push(lines[i]);
    }
    return out;
}

function bulletEntries(lines) {
    const entries = [];
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        entries.push(trimmed.replace(/^[-*]\s+/, ""));
    }
    return entries;
}

function sectionText(lines, heading) {
    return sectionLines(lines, heading).join("\n").trim();
}

function migrateText(text, date) {
    const parsed = parseGoal(text);
    if (!parsed.ok) {
        const error = new Error("GOAL.md did not parse: " + (parsed.error || "unknown error"));
        error.parsed = parsed;
        throw error;
    }
    // parseGoal can be ok:true while a check script is invalid; carrying that check over without
    // its script would silently demote it to review-only. Refuse and name every affected check.
    const invalidScripts = parsed.checks.filter(check => check.scriptError);
    if (invalidScripts.length) {
        const detail = invalidScripts.map(check => check.id + " (" + check.scriptError + ")").join(", ");
        const error = new Error("GOAL.md has invalid exercise scripts; fix them before migrating: " + detail);
        error.parsed = parsed;
        throw error;
    }
    const lines = String(text == null ? "" : text).split(/\r?\n/);
    const day = date ? String(date).slice(0, 10) : new Date().toISOString().slice(0, 10);
    const checks = parsed.checks.map(check => {
        const entry = { id: check.id, sentence: check.sentence };
        if (check.script) entry.script = check.script;
        return entry;
    });
    // The migrated chunk shares one id namespace with the checks, so a legacy check id of C1
    // would collide with a hard-coded chunk id. Pick the first unused C<n>.
    const usedIds = new Set(checks.map(check => check.id));
    let chunkNumber = 1;
    while (usedIds.has("C" + chunkNumber)) chunkNumber++;
    const blockers = Object.keys(parsed.blockers).map(id => ({
        check: id, reason: parsed.blockers[id].reason, tried: parsed.blockers[id].tried
    }));
    const spec = {
        version: 1,
        status: parsed.status,
        outcome: sectionText(lines, "Outcome"),
        contracts: bulletEntries(sectionLines(lines, "Fixed contracts")),
        constraints: bulletEntries(sectionLines(lines, "Constraints")),
        nonGoals: bulletEntries(sectionLines(lines, "Non-goals")),
        chunks: [{ id: "C" + chunkNumber, title: "Migrated checks", dependsOn: [], checks }],
        blockers,
        notes: bulletEntries(sectionLines(lines, "Notes"))
            .concat(["Migrated from GOAL.md on " + day + "."])
    };
    // Refuse to write a spec our own parser rejects (e.g. zero checks, empty Outcome).
    const reparsed = parseSpec(JSON.stringify(spec));
    if (!reparsed.ok) {
        const error = new Error("Migrated spec.json would not pass spec lint: " + reparsed.error);
        error.parsed = reparsed;
        throw error;
    }
    return JSON.stringify(spec, null, 2) + "\n";
}

function migrateWorkspace(workspaceDir) {
    const goalPath = path.join(workspaceDir, GOAL_FILE);
    const specPath = path.join(workspaceDir, SPEC_FILE);
    let text;
    try { text = fs.readFileSync(goalPath, "utf8"); }
    catch (e) {
        if (e && e.code === "ENOENT") throw new Error("No GOAL.md in " + workspaceDir + "; nothing to migrate.");
        throw new Error("Cannot read " + goalPath + ": " + (e && e.message ? e.message : e));
    }
    const output = migrateText(text);
    // Exclusive create: fails with EEXIST for any existing path — including a dangling symlink —
    // so a race or symlink swap can never redirect the write.
    try { fs.writeFileSync(specPath, output, { encoding: "utf8", flag: "wx" }); }
    catch (e) {
        if (e && e.code === "EEXIST") throw new Error(specPath + " already exists; refusing to overwrite it.");
        throw new Error("Cannot write " + specPath + ": " + (e && e.message ? e.message : e));
    }
    return { specPath, goalPath };
}

module.exports = { migrateText, migrateWorkspace };
