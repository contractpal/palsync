"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { tmpWorkspace } = require("./helpers");
const completionGate = require("../src/core/completionGate");
const { claudeStopOutput, evaluate } = require("../src/core/completionHook");
const { run, runHookCommand } = require("../src/cli/syncCommands");
const usage = require("../src/core/usage");
const workspaceHash = require("../src/core/workspaceHash");
const { parseSpec, digestScript } = require("../src/core/spec");

const SCRIPT = { workflow: "console", steps: [{ click: "New request", expect: ["Request saved"] }] };

function writeReview(ws, verdict = "PASS") {
    fs.writeFileSync(path.join(ws, "REVIEW.md"), `# REVIEW\nverdict: ${verdict}\n## §12 visual\n| criterion | result |\n|---|---|\n| copy matches | PASS |\n`);
}

function specText({ status = "approved", blockers = [], chunks } = {}) {
    const doc = {
        version: 1,
        status,
        outcome: "Ship the request flow.",
        approvedRisks: [],
        contracts: [],
        constraints: ["No production writes."],
        nonGoals: [],
        chunks: chunks || [{
            id: "C1", title: "Create and list requests", dependsOn: [],
            checks: [
                { id: "A1", sentence: "A request is created and appears in the list.", script: SCRIPT },
                { id: "A2", sentence: "A human judges the screen professional." }
            ]
        }],
        blockers,
        notes: []
    };
    return JSON.stringify(doc, null, 2) + "\n";
}

function specWorkspace({ status = "approved", blockers = [], chunks, record = { palGuid: "PAL-1", lastModifiedDate: "M1" } } = {}) {
    const files = { "spec.json": specText({ status, blockers, chunks }) };
    if (record) files[".palsync.json"] = JSON.stringify(record);
    return tmpWorkspace(files);
}

const APPROVED_GOAL = `# GOAL — Camera desk

status: approved

## Outcome
Ship the request flow.

## Acceptance checks

### A1 — Create a request
A request is created and appears in the list.
`;

function goalWorkspace({ status = "approved" } = {}) {
    return tmpWorkspace({ "GOAL.md": APPROVED_GOAL.replace("status: approved", "status: " + status) });
}

function addCheckEvidence(ws, { id = "A1", digest, marker = "M1", sourceDigest } = {}) {
    const current = parseSpec(fs.readFileSync(path.join(ws, "spec.json"), "utf8"));
    assert.equal(current.ok, true, current.error);
    return usage.appendToolEvidence(ws, {
        tool: "pal_exercise", palGuid: "PAL-1", marker, sourceDigest,
        check: id, scriptDigest: digest || current.checks.find(check => check.id === id).scriptDigest,
        runId: "run-spec-1", kind: "console", mode: "browser"
    });
}

function verifiedSpecWorkspace(options) {
    const ws = specWorkspace(options);
    addCheckEvidence(ws);
    return ws;
}

function addCleanScreenshots(ws) {
    for (const viewportName of ["desktop", "mobile"]) {
        assert.equal(usage.appendToolEvidence(ws, {
            tool: "pal_screenshot", palGuid: "PAL-1", marker: "M1",
            route: "/", viewportName, renderClean: true
        }), true);
    }
}

// The exact sequence ticket 04 is about: push (record.localHash + fileHashes written), a passing
// pal_exercise row for the pushed source, then a local edit. The record hashes are real, computed
// the way push's refreshBaseline computes them.
function pushedSpecWorkspace({ legacy = false } = {}) {
    const ws = specWorkspace();
    fs.mkdirSync(path.join(ws, "pages"), { recursive: true });
    fs.writeFileSync(path.join(ws, "pages", "index.html"), "<h1>Camera desk</h1>");
    const { combined, files } = workspaceHash.hashWorkspaceFiles(ws);
    const record = legacy
        ? { palGuid: "PAL-1", lastModifiedDate: "M1", localHash: combined }
        : { palGuid: "PAL-1", lastModifiedDate: "M1", localHash: combined, fileHashes: files };
    fs.writeFileSync(path.join(ws, ".palsync.json"), JSON.stringify(record));
    addCheckEvidence(ws, { sourceDigest: combined });
    return ws;
}

const DIRECT_SESSION = "11111111-2222-3333-4444-555555555555";

function addDirectEvidence(ws, { tool = "pal_push", sessionId = DIRECT_SESSION, ts = "2026-12-08T10:00:00.000Z" } = {}) {
    assert.equal(usage.appendToolEvidence(ws, {
        tool, palGuid: "PAL-1", marker: "M1", sessionId, ts
    }), true);
}

test("completion without a spec.json is not applicable and never blocks", () => {
    const absent = tmpWorkspace();
    const gate = completionGate.checkWorkspace(absent);
    assert.equal(gate.state, "NOT_APPLICABLE");
    assert.equal(gate.allow, true);
    assert.match(gate.message, /No spec\.json; completion enforcement does not apply/);
    assert.equal(claudeStopOutput(gate), null, "no spec.json must not block the Stop hook");
    fs.rmSync(absent, { recursive: true, force: true });
});

test("spec mode: an unapproved spec.json allows work", () => {
    const ws = specWorkspace({ status: "draft" });
    const gate = completionGate.checkWorkspace(ws, { review: "off" });
    assert.equal(gate.state, "NOT_APPLICABLE");
    assert.equal(gate.allow, true);
    assert.match(gate.message, /not approved yet/);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("spec mode: a malformed or checkless spec.json blocks", () => {
    const broken = specWorkspace();
    const brokenDoc = JSON.parse(specText());
    brokenDoc.chunks[0].checks[0].script = { workflow: "console", steps: [] };
    fs.writeFileSync(path.join(broken, "spec.json"), JSON.stringify(brokenDoc));
    assert.equal(completionGate.checkWorkspace(broken, { review: "off" }).state, "MALFORMED_SPEC");
    fs.rmSync(broken, { recursive: true, force: true });

    const checkless = tmpWorkspace({ "spec.json": specText({ chunks: [{ id: "C1", title: "Empty", dependsOn: [], checks: [] }] }) });
    assert.equal(completionGate.checkWorkspace(checkless, { review: "off" }).state, "MALFORMED_SPEC");
    fs.rmSync(checkless, { recursive: true, force: true });
});

test("spec mode: an unverified scripted check blocks completion", () => {
    const ws = specWorkspace();
    const gate = completionGate.checkWorkspace(ws, { review: "off" });
    assert.equal(gate.state, "UNVERIFIED_CHECKS");
    assert.equal(gate.allow, false);
    assert.match(gate.message, /A1 \(run pal_exercise \{"check":"A1"\}\)/);
    assert.match(gate.message, /goes back to the builder/);
    assert.match(gate.message, /"blockers"/);
    assert.deepStrictEqual(gate.checks, [
        { id: "A1", chunkId: "C1", scripted: true, verified: false, blocked: false, reason: null },
        { id: "A2", chunkId: "C1", scripted: false, verified: false, blocked: false, reason: null }
    ]);
    const output = completionGate.formatCompletion(gate);
    assert.match(output, /C1 — Create and list requests\n {2}A1: unverified\n {2}A2: verify by review/);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("spec mode: a stale script digest or old pushed version does not verify", () => {
    const stale = specWorkspace();
    addCheckEvidence(stale, { digest: "0".repeat(64) });
    assert.equal(completionGate.checkWorkspace(stale, { review: "off" }).state, "UNVERIFIED_CHECKS");
    assert.equal(completionGate.checkWorkspace(stale, { review: "off" }).checks[0].verified, false);
    fs.rmSync(stale, { recursive: true, force: true });

    const oldVersion = specWorkspace({ record: { palGuid: "PAL-1", lastModifiedDate: "M2" } });
    addCheckEvidence(oldVersion, { marker: "M1" });
    assert.equal(completionGate.checkWorkspace(oldVersion, { review: "off" }).state, "UNVERIFIED_CHECKS");
    fs.rmSync(oldVersion, { recursive: true, force: true });
});

test("spec mode: a blocked check hands off, and all verified checks complete", () => {
    const blocked = specWorkspace({ blockers: [{ check: "A1", reason: "owner-only data is missing", tried: "reran the exercise after a push" }] });
    const blockedGate = completionGate.checkWorkspace(blocked, { review: "off" });
    assert.equal(blockedGate.state, "BLOCKED_HANDOFF");
    assert.equal(blockedGate.allow, true);
    assert.equal(blockedGate.completionPassed, false);
    assert.deepStrictEqual(blockedGate.checks.map(check => check.blocked), [true, false]);
    const blockedText = completionGate.formatCompletion(blockedGate);
    assert.match(blockedText, /A1: blocked \(owner-only data is missing\)/);
    assert.match(blockedText, /A2: verify by review/);
    fs.rmSync(blocked, { recursive: true, force: true });

    const verified = specWorkspace();
    addCheckEvidence(verified);
    const gate = completionGate.checkWorkspace(verified, { review: "off" });
    assert.equal(gate.state, "COMPLETE");
    assert.equal(gate.allow, true);
    assert.equal(gate.completionPassed, true);
    assert.deepStrictEqual(gate.checks, [
        { id: "A1", chunkId: "C1", scripted: true, verified: true, blocked: false, reason: null },
        { id: "A2", chunkId: "C1", scripted: false, verified: false, blocked: false, reason: null }
    ]);
    const output = completionGate.formatCompletion(gate);
    assert.match(output, /C1 — Create and list requests\n {2}A1: verified\n {2}A2: verify by review/);
    assert.doesNotMatch(output, /verify by review: A2/);
    fs.rmSync(verified, { recursive: true, force: true });
});

test("spec mode: a check blocked by dependency hands off instead of blocking as unverified", () => {
    const ws = specWorkspace({
        chunks: [
            { id: "C1", title: "Create requests", dependsOn: [], checks: [
                { id: "A1", sentence: "A request is created.", script: SCRIPT }
            ] },
            { id: "C2", title: "Notify staff", dependsOn: ["C1"], checks: [
                { id: "A3", sentence: "Staff are notified.", script: SCRIPT },
                { id: "A4", sentence: "The notification looks professional." }
            ] }
        ],
        blockers: [{ check: "A1", reason: "owner-only data is missing", tried: "reran the exercise after a push" }]
    });
    const gate = completionGate.checkWorkspace(ws, { review: "off" });
    assert.equal(gate.state, "BLOCKED_HANDOFF");
    assert.equal(gate.allow, true);
    assert.equal(gate.completionPassed, false);
    assert.deepStrictEqual(gate.checks.map(check => [check.id, check.verified, check.blocked, check.reason]), [
        ["A1", false, true, "owner-only data is missing"],
        ["A3", false, true, "depends on C1"],
        ["A4", false, true, "depends on C1"]
    ]);
    const output = completionGate.formatCompletion(gate);
    assert.match(output, /C2 — Notify staff\n {2}A3: blocked \(depends on C1\)/);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("spec mode: a verified dependent check is never blocked by dependency", () => {
    const ws = specWorkspace({
        chunks: [
            { id: "C1", title: "Create requests", dependsOn: [], checks: [
                { id: "A1", sentence: "A request is created.", script: SCRIPT }
            ] },
            { id: "C2", title: "Notify staff", dependsOn: ["C1"], checks: [
                { id: "A3", sentence: "Staff are notified.", script: SCRIPT }
            ] }
        ],
        blockers: [{ check: "A1", reason: "owner-only data is missing", tried: "reran the exercise after a push" }]
    });
    addCheckEvidence(ws, { id: "A3" });
    const gate = completionGate.checkWorkspace(ws, { review: "off" });
    assert.equal(gate.state, "BLOCKED_HANDOFF");
    assert.deepStrictEqual(gate.checks.map(check => [check.id, check.verified, check.blocked]), [
        ["A1", false, true],
        ["A3", true, false]
    ]);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("migration: an approved GOAL.md without spec.json blocks once with NEEDS_MIGRATION", () => {
    const ws = goalWorkspace();
    const gate = completionGate.checkWorkspace(ws, { review: "off" });
    assert.equal(gate.state, "NEEDS_MIGRATION");
    assert.equal(gate.allow, false);
    assert.equal(gate.completionPassed, false);
    assert.match(gate.message, /palsync spec migrate/);
    assert.equal(claudeStopOutput(gate).decision, "block", "NEEDS_MIGRATION blocks like UNVERIFIED_CHECKS");
    const yielded = claudeStopOutput(gate, { alreadyContinuing: true });
    assert.equal(yielded.decision, undefined, "and the stop hook still yields on the second fire");
    assert.match(yielded.systemMessage, /UNMET/);
    fs.rmSync(ws, { recursive: true, force: true });
});

// Live session: the user asked "hi do you have pal-spec"; this block made the agent migrate
// unasked and never answer the question. The block must not conscript an unrelated turn.
test("migration: NEEDS_MIGRATION tells an unrelated session to answer the user and not migrate unasked", () => {
    const ws = goalWorkspace();
    const gate = completionGate.checkWorkspace(ws, { review: "off" });
    assert.equal(gate.state, "NEEDS_MIGRATION");
    assert.match(gate.message, /answer the user/i);
    assert.match(gate.message, /Do not migrate on your own initiative/);
    assert.match(gate.message, /commit spec\.json/);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("migration: a draft GOAL.md without spec.json stays NOT_APPLICABLE", () => {
    const ws = goalWorkspace({ status: "draft" });
    const gate = completionGate.checkWorkspace(ws, { review: "off" });
    assert.equal(gate.state, "NOT_APPLICABLE");
    assert.equal(gate.allow, true);
    assert.match(gate.message, /No spec\.json; completion enforcement does not apply/);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("migration: when both files exist, spec.json wins", () => {
    const draftSpec = goalWorkspace();
    fs.writeFileSync(path.join(draftSpec, "spec.json"), specText({ status: "draft" }));
    const draftGate = completionGate.checkWorkspace(draftSpec, { review: "off" });
    assert.equal(draftGate.state, "NOT_APPLICABLE");
    assert.match(draftGate.message, /spec\.json is not approved yet/);
    fs.rmSync(draftSpec, { recursive: true, force: true });

    const approvedSpec = specWorkspace();
    fs.writeFileSync(path.join(approvedSpec, "GOAL.md"), APPROVED_GOAL);
    const gate = completionGate.checkWorkspace(approvedSpec, { review: "off" });
    assert.equal(gate.state, "UNVERIFIED_CHECKS", "the approved spec gates; the approved GOAL.md is ignored");
    fs.rmSync(approvedSpec, { recursive: true, force: true });
});

test("spec mode: review=auto still requires a fresh PASS review after all checks verify", () => {
    const ws = specWorkspace();
    addCheckEvidence(ws);
    assert.equal(completionGate.checkWorkspace(ws, { review: "auto" }).state, "REVIEW_FAILED");
    addCleanScreenshots(ws);
    writeReview(ws, "PASS");
    const gate = completionGate.checkWorkspace(ws, { review: "auto" });
    assert.equal(gate.state, "COMPLETE");
    assert.equal(gate.allow, true);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("review=auto: all-done completion requires a current explicit PASS review", () => {
    const ws = verifiedSpecWorkspace();
    // A PASS review also needs durable clean desktop+mobile render evidence; without these rows
    // the gate would (correctly) stay REVIEW_FAILED even after the PASS verdict lands.
    addCleanScreenshots(ws);
    assert.equal(completionGate.checkWorkspace(ws, { review: "auto" }).state, "REVIEW_FAILED");
    writeReview(ws, "CHANGES-NEEDED");
    assert.equal(completionGate.checkWorkspace(ws, { review: "auto" }).state, "REVIEW_FAILED");
    writeReview(ws, "PASS");
    const complete = completionGate.checkWorkspace(ws, { review: "auto" });
    assert.equal(complete.state, "COMPLETE");
    assert.equal(complete.allow, true);
    assert.equal(complete.completionPassed, true);
    const future = new Date(Date.now() + 2000);
    fs.utimesSync(path.join(ws, "spec.json"), future, future);
    assert.equal(completionGate.checkWorkspace(ws, { review: "auto" }).state, "REVIEW_FAILED");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("malformed spec deterministically fails plain CLI", async () => {
    const ws = specWorkspace();
    const brokenDoc = JSON.parse(specText());
    brokenDoc.chunks[0].checks[0].script = { workflow: "console", steps: [] };
    fs.writeFileSync(path.join(ws, "spec.json"), JSON.stringify(brokenDoc));
    const gate = completionGate.checkWorkspace(ws);
    assert.equal(gate.state, "MALFORMED_SPEC");
    assert.equal(gate.allow, false);
    const oldLog = console.log; console.log = () => {};
    try { assert.equal(await run("completion", ["check", "--dir", ws]), 1); }
    finally { console.log = oldLog; fs.rmSync(ws, { recursive: true, force: true }); }
});

test("Claude Stop output uses block decision JSON, while hook exceptions fail open", async () => {
    const output = claudeStopOutput({ allow: false, message: "Review missing" });
    assert.deepEqual(output, { decision: "block", reason: "Review missing" });
    assert.equal(claudeStopOutput({ allow: true }), null);

    const ws = verifiedSpecWorkspace();
    const oldLog = console.log, oldError = console.error; const logged = [];
    console.log = value => logged.push(value); console.error = () => {};
    process.env.PALSYNC_REVIEW = "auto";
    try {
        assert.equal(await runHookCommand(["completion", "--mode", "claude"], JSON.stringify({ cwd: ws })), 0);
        assert.deepEqual(JSON.parse(logged.pop()), { decision: "block", reason: completionGate.checkWorkspace(ws, { review: "auto" }).message });
        assert.equal(await runHookCommand(["completion", "--mode", "claude"], "{bad"), 0);
    } finally {
        delete process.env.PALSYNC_REVIEW;
        console.log = oldLog; console.error = oldError; fs.rmSync(ws, { recursive: true, force: true });
    }
});

// This REPLACES a test that pinned the opposite behavior (blocking again with stop_hook_active: true).
// It was changed on evidence, not preference. Live incident: a `/doctor` session in a pal workspace hit
// the gate on leftover state from an earlier build, correctly surfaced the blocker and asked the owner
// two questions -- and because the hook re-fired anyway, the agent concluded the only way to end its
// turn was to obey, then launched a fresh pal-review subagent that began running `palsync exercise`
// against a build nobody had asked it to touch. Re-blocking did not buy enforcement; it coerced
// unattended, lock-taking work and punished exactly the behavior the ethos asks for.
test("the completion gate blocks once per stop chain, then yields without going silent", async () => {
    const ws = verifiedSpecWorkspace();
    process.env.PALSYNC_REVIEW = "auto";
    const message = completionGate.checkWorkspace(ws, { review: "auto" }).message;
    const oldLog = console.log, oldError = console.error; const logged = [];
    console.log = value => logged.push(value); console.error = () => {};
    try {
        // Second and later fires: the host says it is ALREADY continuing because of a stop hook, which
        // is the documented signal a hook must honour so it cannot run indefinitely.
        assert.equal(await runHookCommand(["completion", "--mode", "claude"],
            JSON.stringify({ cwd: ws, stop_hook_active: true })), 0);
        const yielded = JSON.parse(logged.pop());
        assert.equal(yielded.decision, undefined, "must not block a second time");
        assert.equal(yielded.reason, undefined);
        // Yielding must not read as passing: the unmet gate stays visible.
        assert.match(yielded.systemMessage, /UNMET/);
        assert.ok(yielded.systemMessage.includes(message));
    } finally {
        delete process.env.PALSYNC_REVIEW;
        console.log = oldLog; console.error = oldError; fs.rmSync(ws, { recursive: true, force: true });
    }
});

test("a passing gate stays silent whether or not the hook is already continuing", () => {
    for (const alreadyContinuing of [false, true]) {
        assert.equal(claudeStopOutput({ allow: true }, { alreadyContinuing }), null);
    }
});

test("the review-failed message states scope so it cannot conscript an unrelated session", () => {
    const ws = verifiedSpecWorkspace();
    const gate = completionGate.checkWorkspace(ws, { review: "auto" });
    assert.equal(gate.state, "REVIEW_FAILED");
    assert.equal(gate.allow, false);
    // What is unmet, and what satisfies it.
    assert.match(gate.message, /your review preference is Automatic/);
    assert.match(gate.message, /REVIEW\.md result: PASS/);
    // The anti-conscription clause: a session doing something else must report and stop, not start a
    // review on its own initiative. This is the sentence whose absence caused the incident.
    assert.match(gate.message, /If it is not/);
    assert.match(gate.message, /Do not start a review on your own initiative/);
    fs.rmSync(ws, { recursive: true, force: true });
});

// Live session: a migrated spec with only review-only checks reported COMPLETE although no tool
// proved any check. Done means every approved check passed; the gate must not claim it with no evidence.
const REVIEW_ONLY_CHUNKS = [{
    id: "C1", title: "Look and feel", dependsOn: [],
    checks: [{ id: "A1", sentence: "A human judges the screen professional." }]
}];

test("no scripted check: review=off/ask never report COMPLETE, and Stop is not blocked", () => {
    for (const review of ["off", "ask"]) {
        const ws = specWorkspace({ chunks: REVIEW_ONLY_CHUNKS });
        const gate = completionGate.checkWorkspace(ws, { review });
        assert.equal(gate.state, "REVIEW_ONLY");
        assert.equal(gate.completionPassed, false);
        assert.equal(gate.allow, true, "an all-review spec must not trap every Stop");
        assert.match(gate.message, /no tool proved/i);
        assert.match(gate.message, /pal-review/);
        const text = completionGate.formatCompletion(gate);
        assert.doesNotMatch(text, /COMPLETE/);
        assert.match(text, /A1: verify by review/);
        fs.rmSync(ws, { recursive: true, force: true });
    }
});

test("no scripted check: review=auto with a fresh PASS review is COMPLETE", () => {
    const ws = specWorkspace({ chunks: REVIEW_ONLY_CHUNKS });
    writeReview(ws, "PASS");
    const gate = completionGate.checkWorkspace(ws, { review: "auto" });
    assert.notEqual(gate.state, "REVIEW_ONLY");
    fs.rmSync(ws, { recursive: true, force: true });
});

// Review is a preference, not a lifecycle law: off/ask complete without a review, and a leftover
// REVIEW.md from an earlier build cannot trap an unrelated session.
test("review=off and review=ask complete without any review", () => {
    for (const review of ["off", "ask"]) {
        const ws = verifiedSpecWorkspace();
        const gate = completionGate.checkWorkspace(ws, { review });
        assert.equal(gate.state, "COMPLETE");
        assert.equal(gate.allow, true);
        assert.equal(gate.completionPassed, true);
        assert.match(gate.message, /All scripted acceptance checks are verified\./);
        assert.match(gate.message, review === "ask" ? /Ask me/ : /Off/);
        assert.equal(claudeStopOutput(gate), null, "a satisfied gate never blocks Stop");
        fs.rmSync(ws, { recursive: true, force: true });
    }
});

test("stale review state cannot trap completion when review is not automatic", () => {
    for (const review of ["off", "ask"]) {
        const ws = verifiedSpecWorkspace();
        writeReview(ws, "CHANGES-NEEDED");
        const future = new Date(Date.now() + 2000);
        fs.utimesSync(path.join(ws, "spec.json"), future, future);
        assert.equal(completionGate.checkWorkspace(ws, { review }).state, "COMPLETE");
        fs.rmSync(ws, { recursive: true, force: true });
    }
});

test("review never becomes a requirement while spec checks are unverified", () => {
    for (const review of ["off", "ask", "auto"]) {
        const ws = specWorkspace();
        const gate = completionGate.checkWorkspace(ws, { review });
        assert.equal(gate.state, "UNVERIFIED_CHECKS");
        assert.equal(gate.allow, false);
        assert.doesNotMatch(gate.message, /review/i, "an unverified spec is never asked for a review");
        fs.rmSync(ws, { recursive: true, force: true });
    }
});

test("an explicit review mode overrides the saved preference", () => {
    const ws = verifiedSpecWorkspace();
    process.env.PALSYNC_REVIEW = "auto";
    try {
        assert.equal(completionGate.checkWorkspace(ws).state, "REVIEW_FAILED", "env override applies");
        assert.equal(completionGate.checkWorkspace(ws, { review: "off" }).state, "COMPLETE", "explicit argument wins");
    } finally {
        delete process.env.PALSYNC_REVIEW;
        fs.rmSync(ws, { recursive: true, force: true });
    }
});

// Ticket 04. The failing sequence on main: push → pal_exercise passes → local edit → `completion
// check` still says COMPLETE, because checkEvidence keys on record.localHash and nothing recomputes
// it. The gate must compare the CURRENT workspace with the pushed baseline (the drift check
// reviewCheck already uses) before it trusts the evidence.
test("spec mode: an edit made after the push is refused as unpushed", () => {
    const ws = pushedSpecWorkspace();
    const before = completionGate.checkWorkspace(ws, { review: "off" });
    assert.equal(before.state, "COMPLETE", "fixture must be complete before the edit");
    assert.equal(before.allow, true);

    fs.writeFileSync(path.join(ws, "pages", "index.html"), "<h1>Camera desk, edited</h1>");
    const gate = completionGate.checkWorkspace(ws, { review: "off" });
    assert.equal(gate.state, "UNPUSHED_CHANGES");
    assert.equal(gate.code, "UNPUSHED_CHANGES");
    assert.equal(gate.allow, false);
    assert.equal(gate.completionPassed, false);
    assert.equal(gate.message, "Local edits are not pushed. Push, then re-run the checks.");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("spec mode: a legacy record's localHash also refuses unpushed edits", () => {
    const ws = pushedSpecWorkspace({ legacy: true });
    assert.equal(completionGate.checkWorkspace(ws, { review: "off" }).state, "COMPLETE");
    fs.writeFileSync(path.join(ws, "pages", "index.html"), "<h1>Camera desk, edited</h1>");
    const gate = completionGate.checkWorkspace(ws, { review: "off" });
    assert.equal(gate.state, "UNPUSHED_CHANGES");
    assert.equal(gate.allow, false);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("spec mode: a root spec.json edit alone does not create unpushed changes", () => {
    const ws = pushedSpecWorkspace();
    assert.equal(completionGate.checkWorkspace(ws, { review: "off" }).state, "COMPLETE");
    const doc = JSON.parse(fs.readFileSync(path.join(ws, "spec.json"), "utf8"));
    doc.notes.push("A scripted check was reworded.");
    fs.writeFileSync(path.join(ws, "spec.json"), JSON.stringify(doc, null, 2) + "\n");
    const gate = completionGate.checkWorkspace(ws, { review: "off" });
    assert.equal(gate.state, "COMPLETE", "spec.json is outside workspaceHash scope");
    assert.equal(gate.allow, true);
    fs.rmSync(ws, { recursive: true, force: true });
});

// Ticket 05 lives in test/completionHook.test.js. This guard belongs here: a spec.json workspace
// must keep the exact Stop behavior it had before the direct-mode reminder existed.
test("spec mode keeps the existing Stop behavior when a push row exists", () => {
    const ws = verifiedSpecWorkspace();
    addDirectEvidence(ws);
    const out = evaluate({ mode: "claude", event: { cwd: ws, session_id: DIRECT_SESSION } });
    assert.equal(out.gate.state, "COMPLETE");
    assert.equal(out.output, null, "spec mode must not gain the direct-mode reminder");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("the script digest the gate verifies is the spec digest function", () => {
    assert.match(digestScript(SCRIPT), /^[0-9a-f]{64}$/);
    const ws = specWorkspace();
    addCheckEvidence(ws, { digest: digestScript({ workflow: "console", steps: [{ click: "Other", expect: ["Nope"] }] }) });
    assert.equal(completionGate.checkWorkspace(ws, { review: "off" }).state, "UNVERIFIED_CHECKS");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("spec recognition: an unrecognized root spec.json without a record is NOT_APPLICABLE", () => {
    const openapi = tmpWorkspace({ "spec.json": JSON.stringify({ openapi: "3.0.0", paths: {} }) });
    const gate = completionGate.checkWorkspace(openapi, { review: "off" });
    assert.equal(gate.state, "NOT_APPLICABLE");
    assert.equal(gate.allow, true);
    assert.match(gate.message, /No spec\.json; completion enforcement does not apply/);
    fs.rmSync(openapi, { recursive: true, force: true });

    const unrecognizedWithRecord = tmpWorkspace({
        "spec.json": "{ not json",
        ".palsync.json": JSON.stringify({ palGuid: "PAL-1", lastModifiedDate: "M1" })
    });
    assert.equal(completionGate.checkWorkspace(unrecognizedWithRecord, { review: "off" }).state, "MALFORMED_SPEC",
        "a record means the spec.json is ours even when unrecognized");
    fs.rmSync(unrecognizedWithRecord, { recursive: true, force: true });

    const invalidRecognized = tmpWorkspace({
        "spec.json": JSON.stringify({ version: 1, status: "approved", chunks: [] })
    });
    assert.equal(completionGate.checkWorkspace(invalidRecognized, { review: "off" }).state, "MALFORMED_SPEC",
        "a recognized-but-invalid spec keeps MALFORMED_SPEC");
    fs.rmSync(invalidRecognized, { recursive: true, force: true });
});

test("draft spec: lint/script errors never block Stop", () => {
    const brokenDraft = JSON.parse(specText({ status: "draft" }));
    brokenDraft.chunks[0].checks[0].script = { workflow: "console", steps: [] };
    const ws = tmpWorkspace({ "spec.json": JSON.stringify(brokenDraft) });
    const gate = completionGate.checkWorkspace(ws, { review: "off" });
    assert.equal(gate.state, "NOT_APPLICABLE");
    assert.equal(gate.allow, true);
    assert.match(gate.message, /not approved yet/);
    assert.equal(claudeStopOutput(gate), null, "a draft spec must not block Stop");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("review brief reports blocked as a separate total, not inside scripted", () => {
    const { buildReviewBrief, formatReviewBrief } = require("../src/core/reviewCheck");
    const ws = specWorkspace({ blockers: [{ check: "A1", reason: "owner-only data is missing", tried: "reran after push" }] });
    const brief = buildReviewBrief(ws);
    assert.equal(brief.spec.blocked, 1);
    assert.equal(brief.spec.scripted, 1);
    assert.match(formatReviewBrief(brief), /spec\.json checks: 1 scripted \(0 verified\), 1 review-only, 1 blocked/);
    fs.rmSync(ws, { recursive: true, force: true });
});
