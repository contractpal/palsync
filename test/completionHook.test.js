"use strict";
// Stop-hook behavior for direct (`pal-fix`) sessions. No spec.json means the completion gate is
// NOT_APPLICABLE and "done" is a self-report, so the hook adds one ADVISORY notice when the current
// pushed version has no runtime check. It must never block: Stop fires on every reply, including a
// reply that ends the turn to ask the user a question.
//
// The notice is keyed on records (the pushed digest), not sessions: Claude Code sends no session id
// to the MCP server, so real evidence rows there carry no sessionId.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { tmpWorkspace } = require("./helpers");
const usage = require("../src/core/usage");
const { FILENAME } = require("../src/core/palsyncfile");
const { evaluate } = require("../src/core/completionHook");

const DIGEST = "digest-pushed";
const MESSAGE = "The pushed version has no runtime check yet.";

function workspace(localHash = DIGEST) {
    const ws = tmpWorkspace();
    fs.writeFileSync(path.join(ws, FILENAME), JSON.stringify({ palGuid: "PAL-1", localHash }));
    return ws;
}

// Rows as Claude Code writes them: no sessionId.
function addEvidence(ws, { tool = "pal_push", sourceDigest = DIGEST, ts = "2026-12-08T10:00:00.000Z" } = {}) {
    assert.equal(usage.appendToolEvidence(ws, { tool, palGuid: "PAL-1", marker: "M1", sourceDigest, ts }), true);
}

function stop(ws) {
    return evaluate({ mode: "claude", event: { cwd: ws, session_id: "11111111-2222-3333-4444-555555555555" } });
}

test("direct mode: a push with no runtime check reminds and never blocks, with no session id on rows", () => {
    const ws = workspace();
    addEvidence(ws);
    const out = stop(ws);
    assert.equal(out.gate.state, "NOT_APPLICABLE");
    assert.equal(out.output.decision, undefined, "the reminder must never block");
    assert.equal(out.output.reason, undefined);
    assert.equal(out.output.systemMessage, MESSAGE);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("direct mode: a proof row for the pushed version clears the reminder", () => {
    for (const tool of ["pal_exercise", "pal_screenshot", "pal_test", "pal_fetch"]) {
        const ws = workspace();
        addEvidence(ws);
        addEvidence(ws, { tool, ts: "2026-12-08T10:05:00.000Z" });
        assert.equal(stop(ws).output, null, tool + " on the pushed version must clear the reminder");
        fs.rmSync(ws, { recursive: true, force: true });
    }
});

test("direct mode: a proof row for an older version does not clear the reminder", () => {
    const ws = workspace();
    addEvidence(ws, { tool: "pal_exercise", sourceDigest: "digest-old", ts: "2026-12-08T09:00:00.000Z" });
    addEvidence(ws);
    assert.equal(stop(ws).output.systemMessage, MESSAGE);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("direct mode: a push of an older version (pulled since) emits nothing", () => {
    const ws = workspace("digest-after-pull");
    addEvidence(ws);
    assert.equal(stop(ws).output, null);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("direct mode: no record or no push emits nothing", () => {
    const noRecord = tmpWorkspace();
    addEvidence(noRecord);
    assert.equal(stop(noRecord).output, null);
    fs.rmSync(noRecord, { recursive: true, force: true });

    const noPush = workspace();
    assert.equal(stop(noPush).output, null);
    fs.rmSync(noPush, { recursive: true, force: true });
});
