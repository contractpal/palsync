"use strict";
// What remains of goal.js after ticket 03: parseGoal/readGoal, used only by `palsync spec migrate`
// (specMigrate.js, covered in test/spec.test.js) and the completion gate's NEEDS_MIGRATION probe.
// The pal_exercise {check} resolution tests live here too, now against spec.json fixtures (no
// server: every case fails before runExercise). parse/lint/digest cases for spec.json live in
// test/spec.test.js; lintGoal/formatGoalLint/checkEvidence/readRecord left with their consumers.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { tmpWorkspace } = require("./helpers");
const { parseGoal, readGoal, digestScript } = require("../src/core/goal");
const { TOOLS } = require("../src/mcp/tools");

function goal({ status = "approved", checks = "", tail = "" } = {}) {
    return "# GOAL — Camera desk\n\nstatus: " + status + "\n\n## Outcome\nShip the camera request flow.\n\n" +
        "## Acceptance checks\n" + checks + "\n## Constraints\nNo production writes.\n" + tail;
}

const SCRIPT_A1 = `

### A1 — Create a request
A request is created and appears in the list.

\`\`\`json
{ "workflow": "console", "steps": [ { "click": "New request", "expect": ["Request saved"] } ] }
\`\`\`
`;

const REVIEW_A2 = `

### A2 — Looks professional
A human judges the screen professional.
`;

test("parseGoal: approved goal with a scripted and a review-only check", () => {
    const parsed = parseGoal(goal({ checks: SCRIPT_A1 + REVIEW_A2, tail: "\n## Blockers\n- BLOCKED A2: owner must judge the screen || tried: captured desktop and mobile screenshots\n" }));
    assert.equal(parsed.ok, true, parsed.error);
    assert.equal(parsed.status, "approved");
    assert.equal(parsed.checks.length, 2);
    assert.deepStrictEqual(parsed.checks.map(check => check.id), ["A1", "A2"]);
    assert.equal(parsed.checks[0].title, "Create a request");
    assert.match(parsed.checks[0].sentence, /A request is created and appears in the list/);
    assert.ok(parsed.checks[0].script);
    assert.equal(parsed.checks[0].script.workflow, "console");
    assert.equal(parsed.checks[0].scriptError, null);
    assert.match(parsed.checks[0].scriptDigest, /^[0-9a-f]{64}$/);
    assert.equal(parsed.checks[1].script, null);
    assert.equal(parsed.checks[1].scriptError, null);
    assert.deepStrictEqual(parsed.blockers, {
        A2: { reason: "owner must judge the screen", tried: "captured desktop and mobile screenshots" }
    });
});

test("parseGoal: status is case-insensitive and accepted dashes mark the check title", () => {
    const enDash = goal({ checks: "\n### B1 – First\nSentence.\n" }).replace("status: approved", "STATUS: Approved");
    assert.equal(parseGoal(enDash).status, "approved");
    assert.equal(parseGoal(enDash).checks[0].id, "B1");
    assert.equal(parseGoal(enDash).checks[0].title, "First");
    const hyphen = goal({ checks: "\n### B2 - Second\nSentence.\n" });
    assert.equal(parseGoal(hyphen).checks[0].id, "B2");
    assert.equal(parseGoal(hyphen).checks[0].title, "Second");
});

test("parseGoal: invalid and duplicate check ids are errors", () => {
    const invalid = parseGoal(goal({ checks: "\n### 1 — Bad id\nSentence.\n" }));
    assert.equal(invalid.ok, false);
    assert.ok(invalid.errors.some(error => /Invalid acceptance-check id/.test(error)));
    const duplicate = parseGoal(goal({ checks: "\n### A1 — One\nOne.\n\n### A1 — Two\nTwo.\n" }));
    assert.equal(duplicate.ok, false);
    assert.ok(duplicate.errors.some(error => /Duplicate acceptance-check id A1/.test(error)));
    assert.equal(parseGoal(goal({ checks: "\n### A1\nNo title.\n" })).ok, false);
});

test("parseGoal: script shape and exercise-step validation are parse errors", () => {
    const badJson = parseGoal(goal({ checks: "\n### A1 — T\nS.\n\n```json\n{ not json }\n```\n" }));
    assert.match(badJson.checks[0].scriptError, /invalid JSON/);
    const unknownKey = parseGoal(goal({ checks: "\n### A1 — T\nS.\n\n```json\n{ \"steps\": [ { \"click\": \"Save\" } ], \"extra\": true }\n```\n" }));
    assert.match(unknownKey.checks[0].scriptError, /unknown key/);
    const emptySteps = parseGoal(goal({ checks: "\n### A1 — T\nS.\n\n```json\n{ \"steps\": [] }\n```\n" }));
    assert.match(emptySteps.checks[0].scriptError, /non-empty array/);
    const badStep = parseGoal(goal({ checks: "\n### A1 — T\nS.\n\n```json\n{ \"steps\": [ {} ] }\n```\n" }));
    assert.match(badStep.checks[0].scriptError, /does nothing/);
    const badInitial = parseGoal(goal({ checks: "\n### A1 — T\nS.\n\n```json\n{ \"steps\": [ { \"click\": \"Save\" } ], \"initial\": { \"page\": \"/x\" } }\n```\n" }));
    assert.match(badInitial.checks[0].scriptError, /initial\.expect/);
    const badWorkflow = parseGoal(goal({ checks: "\n### A1 — T\nS.\n\n```json\n{ \"workflow\": \"mobile\", \"steps\": [ { \"click\": \"Save\" } ] }\n```\n" }));
    assert.match(badWorkflow.checks[0].scriptError, /workflow must be/);
});

test("script digests are canonical and change with the script", () => {
    const one = parseGoal(goal({ checks: SCRIPT_A1 })).checks[0].scriptDigest;
    const reordered = parseGoal(goal({ checks: `

### A1 — Create a request
A request is created and appears in the list.

\`\`\`json
{"steps":[{"expect":["Request saved"],"click":"New request"}],"workflow":"console"}
\`\`\`
` })).checks[0].scriptDigest;
    assert.equal(one, reordered);
    assert.notEqual(one, digestScript({ workflow: "console", steps: [{ click: "New request", expect: ["Other"] }] }));
});

test("parseGoal: blocker lines are read only inside ## Blockers and are validated", () => {
    const elsewhere = parseGoal(goal({ checks: REVIEW_A2, tail: "\n## Notes\n- BLOCKED A2: not read here || tried: nothing\n" }));
    assert.deepStrictEqual(elsewhere.blockers, {});
    assert.equal(elsewhere.ok, true);

    const unknown = parseGoal(goal({ checks: REVIEW_A2, tail: "\n## Blockers\n- BLOCKED A9: reason || tried: effort\n" }));
    assert.equal(unknown.ok, false);
    assert.ok(unknown.errors.some(error => /unknown acceptance check A9/.test(error)));

    const noTried = parseGoal(goal({ checks: REVIEW_A2, tail: "\n## Blockers\n- BLOCKED A2: reason ||\n" }));
    assert.equal(noTried.ok, false);
    assert.ok(noTried.errors.some(error => /Malformed blocker line/.test(error)));

    const emptyReason = parseGoal(goal({ checks: REVIEW_A2, tail: "\n## Blockers\n- BLOCKED A2:  || tried: effort\n" }));
    assert.equal(emptyReason.ok, false);
    assert.ok(emptyReason.errors.some(error => /non-empty reason/.test(error)));
});

test("readGoal: absent GOAL.md is null; present GOAL.md carries its path", () => {
    const absent = tmpWorkspace();
    assert.equal(readGoal(absent), null);
    fs.rmSync(absent, { recursive: true, force: true });
    const ws = tmpWorkspace({ "GOAL.md": goal({ status: "draft" }) });
    const parsed = readGoal(ws);
    assert.equal(parsed.status, "draft");
    assert.equal(parsed.path, path.join(ws, "GOAL.md"));
    fs.rmSync(ws, { recursive: true, force: true });
});

// ---- pal_exercise {check}: all failures resolve before runExercise (no server) ----

function specJson({ chunks, blockers = [] } = {}) {
    return JSON.stringify({
        version: 1,
        status: "approved",
        outcome: "Ship the camera request flow.",
        approvedRisks: [],
        contracts: [],
        constraints: ["No production writes."],
        nonGoals: [],
        chunks: chunks || [{
            id: "C1", title: "Camera desk", dependsOn: [],
            checks: [
                { id: "A1", sentence: "A request is created and appears in the list.",
                    script: { workflow: "console", steps: [{ click: "New request", expect: ["Request saved"] }] } },
                { id: "A2", sentence: "A human judges the screen professional." }
            ]
        }],
        blockers,
        notes: []
    }, null, 2) + "\n";
}

function exerciseTool() {
    const tool = TOOLS.find(value => value.name === "pal_exercise");
    assert.ok(tool, "missing pal_exercise");
    return tool;
}

async function resolveCheck(ws, args) {
    return exerciseTool().run({ workspaceDir: ws, session: null, record: { palGuid: "PAL-1", lastModifiedDate: "M1" } }, args);
}

test("pal_exercise check: explicit exercise arguments are rejected", async () => {
    const ws = tmpWorkspace({ "spec.json": specJson() });
    const result = await resolveCheck(ws, { check: "A1", steps: [{ click: "Save" }] });
    assert.equal(result.ran, false);
    assert.match(result.message, /omit steps/);
    assert.match(result.message, /spec\.json script/);
    const withWorkflow = await resolveCheck(ws, { check: "A1", workflow: "console" });
    assert.equal(withWorkflow.ran, false);
    assert.match(withWorkflow.message, /omit steps/);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("pal_exercise check: missing spec.json, unknown id, review-only, and invalid script errors", async () => {
    const absent = tmpWorkspace();
    assert.match((await resolveCheck(absent, { check: "A1" })).message, /no spec\.json/);
    fs.rmSync(absent, { recursive: true, force: true });

    const ws = tmpWorkspace({ "spec.json": specJson() });
    assert.match((await resolveCheck(ws, { check: "A3" })).message, /no acceptance check "A3".*known ids: A1, A2/);
    assert.match((await resolveCheck(ws, { check: "A2" })).message, /no exercise script; verify it by review/);
    fs.rmSync(ws, { recursive: true, force: true });

    const broken = tmpWorkspace({ "spec.json": specJson({
        chunks: [{
            id: "C1", title: "Camera desk", dependsOn: [],
            checks: [{ id: "A1", sentence: "A request is created.", script: { workflow: "console", steps: [] } }]
        }]
    }) });
    assert.match((await resolveCheck(broken, { check: "A1" })).message, /spec\.json acceptance check A1 has an invalid script: steps must be a non-empty array/);
    fs.rmSync(broken, { recursive: true, force: true });

    const malformed = tmpWorkspace({ "spec.json": "{ not json" });
    assert.match((await resolveCheck(malformed, { check: "A1" })).message, /spec\.json is malformed/);
    fs.rmSync(malformed, { recursive: true, force: true });
});

test("pal_exercise check: an invalid script in another chunk does not block a valid named check", async () => {
    const ws = tmpWorkspace({ "spec.json": specJson({
        chunks: [
            { id: "C1", title: "Valid chunk", dependsOn: [], checks: [
                { id: "A1", sentence: "A request is created.",
                    script: { workflow: "console", steps: [{ click: "New request", expect: ["Request saved"] }] } }
            ] },
            { id: "C2", title: "Broken chunk", dependsOn: [], checks: [
                { id: "B1", sentence: "Broken script.", script: { workflow: "console", steps: [] } }
            ] }
        ]
    }) });
    // The requested check itself fails on its own invalid script only.
    assert.match((await resolveCheck(ws, { check: "B1" })).message,
        /acceptance check B1 has an invalid script: steps must be a non-empty array/);
    // The valid check in the other chunk resolves past spec validation.
    // With no session the run fails after resolution; either outcome proves it got past.
    let validMessage;
    try { validMessage = String((await resolveCheck(ws, { check: "A1" })).message || ""); }
    catch (e) { validMessage = "run failed after resolution: " + e.message; }
    assert.doesNotMatch(validMessage, /malformed|invalid script|no acceptance check/);
    // A structural error still fails globally even when the named check is valid.
    const structural = JSON.parse(specJson({
        chunks: [{ id: "C1", title: "Valid chunk", dependsOn: [], checks: [
            { id: "A1", sentence: "A request is created.",
                script: { workflow: "console", steps: [{ click: "New request", expect: ["Request saved"] }] } }
        ] }]
    }));
    delete structural.outcome;
    const brokenWs = tmpWorkspace({ "spec.json": JSON.stringify(structural) });
    assert.match((await resolveCheck(brokenWs, { check: "A1" })).message, /spec\.json is malformed: .*outcome must be a non-empty string/);
    fs.rmSync(brokenWs, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
});
