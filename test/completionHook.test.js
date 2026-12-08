"use strict";
// Stop-hook behavior for direct (`pal-fix`) sessions. No GOAL.md means the completion gate is
// NOT_APPLICABLE and "done" is a self-report, so the hook adds one ADVISORY line when this session
// pushed but never ran a runtime check on the pushed version. It must never block: Stop fires on
// every reply, including a reply that ends the turn to ask the user a question.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const { tmpWorkspace } = require("./helpers");
const usage = require("../src/core/usage");
const { evaluate } = require("../src/core/completionHook");

const SESSION = "11111111-2222-3333-4444-555555555555";
const OTHER_SESSION = "66666666-7777-8888-9999-aaaaaaaaaaaa";
const MESSAGE = "You pushed but ran no runtime check on the pushed version.";

function addEvidence(ws, { tool = "pal_push", sessionId = SESSION, ts = "2026-12-08T10:00:00.000Z" } = {}) {
    assert.equal(usage.appendToolEvidence(ws, {
        tool, palGuid: "PAL-1", marker: "M1", sessionId, ts
    }), true);
}

test("direct mode: a push with no runtime check after it reminds and never blocks", () => {
    const ws = tmpWorkspace();
    addEvidence(ws);
    const out = evaluate({ mode: "claude", event: { cwd: ws, session_id: SESSION } });
    assert.equal(out.gate.state, "NOT_APPLICABLE");
    assert.equal(out.output.decision, undefined, "the reminder must never block");
    assert.equal(out.output.reason, undefined);
    assert.equal(out.output.systemMessage, MESSAGE);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("direct mode: a proof row after the push clears the reminder", () => {
    for (const tool of ["pal_exercise", "pal_screenshot", "pal_test", "pal_fetch", "pal_regression"]) {
        const ws = tmpWorkspace();
        addEvidence(ws);
        addEvidence(ws, { tool, ts: "2026-12-08T10:05:00.000Z" });
        const out = evaluate({ mode: "claude", event: { cwd: ws, session_id: SESSION } });
        assert.equal(out.output, null, tool + " after the push must clear the reminder");
        fs.rmSync(ws, { recursive: true, force: true });
    }
});

test("direct mode: a proof row BEFORE the latest push does not clear the reminder", () => {
    const ws = tmpWorkspace();
    addEvidence(ws, { tool: "pal_exercise", ts: "2026-12-08T09:00:00.000Z" });
    addEvidence(ws);
    const out = evaluate({ mode: "claude", event: { cwd: ws, session_id: SESSION } });
    assert.equal(out.output.systemMessage, MESSAGE);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("direct mode: another session's rows neither trigger nor clear the reminder", () => {
    const onlyOther = tmpWorkspace();
    addEvidence(onlyOther, { sessionId: OTHER_SESSION });
    assert.equal(evaluate({ mode: "claude", event: { cwd: onlyOther, session_id: SESSION } }).output, null,
        "another session's push must not trigger the reminder");
    fs.rmSync(onlyOther, { recursive: true, force: true });

    const mixed = tmpWorkspace();
    addEvidence(mixed);
    addEvidence(mixed, { tool: "pal_exercise", sessionId: OTHER_SESSION, ts: "2026-12-08T10:05:00.000Z" });
    assert.equal(evaluate({ mode: "claude", event: { cwd: mixed, session_id: SESSION } }).output.systemMessage,
        MESSAGE, "another session's proof must not clear this session's reminder");
    fs.rmSync(mixed, { recursive: true, force: true });
});

test("direct mode: an event with no session_id emits nothing", () => {
    const ws = tmpWorkspace();
    addEvidence(ws);
    assert.equal(evaluate({ mode: "claude", event: { cwd: ws } }).output, null);
    fs.rmSync(ws, { recursive: true, force: true });
});
