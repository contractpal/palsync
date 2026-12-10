"use strict";
// GOAL.md parsing, kept only for `palsync spec migrate` (specMigrate.js) and the completion
// gate's NEEDS_MIGRATION probe (an approved GOAL.md without spec.json). Every other consumer
// reads spec.json (spec.js): completionGate, pal_exercise {check}, and reviewCheck switched in
// ticket 03, so lintGoal/checkEvidence/readRecord left with them.
const fs = require("fs");
const path = require("path");
// Shared with spec.js: one digest implementation keeps GOAL.md evidence valid after migration.
const { CHECK_ID, parseScript, digestScript } = require("./spec");

const GOAL_FILE = "GOAL.md";

function parseCheckHeading(line) {
    const raw = line.replace(/^###\s+/, "").trim();
    let match = raw.match(/^(\S+?)\s*[—–]\s*(.*)$/);
    if (!match) match = raw.match(/^(\S+)\s+-\s+(.*)$/);
    if (!match) match = raw.match(/^([A-Za-z][A-Za-z0-9_-]{0,31}?)-(.*)$/);
    return match ? { id: match[1].trim(), title: match[2].trim() } : { id: raw, title: "" };
}

function parseGoal(text) {
    const lines = String(text == null ? "" : text).split(/\r?\n/);
    const errors = [];
    const checks = [];
    const blockers = {};
    const seen = new Set();

    // status: a line before the first "## " heading (case-insensitive key; draft|approved).
    let firstSection = lines.findIndex(line => /^##\s+/.test(line));
    if (firstSection === -1) firstSection = lines.length;
    let status = null;
    let statusLines = 0;
    for (let i = 0; i < firstSection; i++) {
        const match = lines[i].match(/^status:\s*(.*?)\s*$/i);
        if (!match) continue;
        statusLines++;
        if (statusLines === 1) {
            const value = match[1].toLowerCase();
            if (value === "draft" || value === "approved") status = value;
            else errors.push("status must be draft or approved (line " + (i + 1) + ").");
        }
    }
    if (!statusLines) errors.push("GOAL.md needs a status line (status: draft|approved) before the first ## heading.");
    else if (statusLines > 1) errors.push("GOAL.md has more than one status line before the first ## heading.");

    // Sections: find the ## Acceptance checks range, then its ### check sections.
    const acceptanceStart = lines.findIndex(line => /^##\s+Acceptance checks\s*$/i.test(line));
    let acceptanceEnd = lines.length;
    if (acceptanceStart !== -1) {
        for (let i = acceptanceStart + 1; i < lines.length; i++) {
            if (/^##\s+/.test(lines[i])) { acceptanceEnd = i; break; }
        }
        let current = null;
        const prose = () => current ? current.prose.join(" ").replace(/\s+/g, " ").trim() : "";
        for (let i = acceptanceStart + 1; i < acceptanceEnd; i++) {
            const line = lines[i];
            const heading = line.match(/^###\s+(.+?)\s*$/);
            if (heading) {
                if (current) current.check.sentence = prose();
                const parsed = parseCheckHeading(line);
                if (!CHECK_ID.test(parsed.id)) {
                    errors.push("Invalid acceptance-check id \"" + parsed.id + "\" (line " + (i + 1) + ").");
                }
                if (!parsed.title) errors.push("Acceptance check " + (parsed.id || "(unknown id)") + " has no title (line " + (i + 1) + ").");
                if (parsed.id && seen.has(parsed.id)) errors.push("Duplicate acceptance-check id " + parsed.id + ".");
                seen.add(parsed.id);
                current = { id: parsed.id, title: parsed.title, prose: [], check: {
                    id: parsed.id, title: parsed.title, sentence: "", script: null, scriptError: null, scriptDigest: null
                } };
                checks.push(current.check);
                continue;
            }
            if (!current) continue;
            const fence = line.match(/^```\s*([A-Za-z0-9_-]*)\s*$/);
            if (fence) {
                const fenceLines = [];
                let closed = false;
                for (i++; i < acceptanceEnd; i++) {
                    if (/^```\s*$/.test(lines[i])) { closed = true; break; }
                    fenceLines.push(lines[i]);
                }
                if (!closed) errors.push("Unclosed code fence in acceptance check " + current.id + ".");
                else if (!current.check.script && !current.check.scriptError && fence[1].toLowerCase() === "json") {
                    const parsedScript = parseScript(fenceLines.join("\n"));
                    current.check.script = parsedScript.script;
                    current.check.scriptError = parsedScript.scriptError;
                    current.check.scriptDigest = parsedScript.scriptDigest || null;
                }
                continue;
            }
            current.prose.push(line);
        }
        if (current) current.check.sentence = prose();
    }

    // Blockers: only lines inside ## Blockers are read.
    const blockersStart = lines.findIndex(line => /^##\s+Blockers\s*$/i.test(line));
    if (blockersStart !== -1) {
        let blockersEnd = lines.length;
        for (let i = blockersStart + 1; i < lines.length; i++) {
            if (/^##\s+/.test(lines[i])) { blockersEnd = i; break; }
        }
        for (let i = blockersStart + 1; i < blockersEnd; i++) {
            const line = lines[i];
            if (!/^\s*-\s*BLOCKED\b/i.test(line)) continue;
            const match = line.match(/^\s*-\s*BLOCKED\s+([A-Za-z][A-Za-z0-9_-]{0,31})\s*:\s*(.*?)\s*\|\|\s*tried\s*:\s*(.*?)\s*$/i);
            if (!match) {
                errors.push("Malformed blocker line (line " + (i + 1) + "); use - BLOCKED <id>: <reason> || tried: <text>.");
                continue;
            }
            let [, id, reason, tried] = match;
            reason = reason.trim();
            tried = tried.trim();
            if (!CHECK_ID.test(id) || !seen.has(id)) {
                errors.push("Blocker names unknown acceptance check " + id + " (line " + (i + 1) + ").");
                continue;
            }
            if (!reason || !tried) {
                errors.push("Blocker for " + id + " needs a non-empty reason and tried text (line " + (i + 1) + ").");
                continue;
            }
            blockers[id] = { reason, tried };
        }
    }

    const parsed = { ok: errors.length === 0, status, checks, blockers, errors };
    if (errors.length) parsed.error = errors.join(" ");
    return parsed;
}

function readGoal(workspaceDir) {
    const file = path.join(workspaceDir, GOAL_FILE);
    let text;
    try { text = fs.readFileSync(file, "utf8"); }
    catch (e) {
        if (e && e.code === "ENOENT") return null;
        const message = "Cannot read " + GOAL_FILE + ": " + (e && e.message ? e.message : e);
        return { ok: false, error: message, status: null, checks: [], blockers: {}, errors: [message], path: file };
    }
    return Object.assign(parseGoal(text), { path: file });
}

module.exports = { GOAL_FILE, parseGoal, readGoal, digestScript };
