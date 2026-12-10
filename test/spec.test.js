"use strict";
// spec.json parser/lint/migrate tests, written from the plan format section (not from the code):
// chunks hold acceptance checks, ids share one namespace, scripts keep the GOAL.md digest.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { tmpWorkspace } = require("./helpers");
const { parseGoal, digestScript: goalDigest } = require("../src/core/goal");
const { SPEC_FILE, parseSpec, readSpec, checkEvidence, lintSpec, formatSpecLint, digestScript } = require("../src/core/spec");
const { migrateText, migrateWorkspace } = require("../src/core/specMigrate");
const { TOOLS } = require("../src/mcp/tools");
const { run: syncRun, USAGE } = require("../src/cli/syncCommands");

const SCRIPT = { workflow: "console", steps: [{ click: "New request", expect: ["Request saved"] }] };

function specDoc(mutator) {
    const doc = {
        version: 1,
        status: "approved",
        outcome: "Staff track service requests from open to closed.",
        approvedRisks: [],
        contracts: ["New request", "Customer email"],
        constraints: [],
        nonGoals: [],
        chunks: [{
            id: "C1", title: "Create and list requests", dependsOn: [],
            checks: [
                { id: "A1", sentence: "Staff create a request; it shows as Open.", script: SCRIPT },
                { id: "A9", sentence: "The console looks professional on desktop and mobile." }
            ]
        }],
        blockers: [],
        notes: []
    };
    if (mutator) mutator(doc);
    return JSON.stringify(doc);
}

function errorsMatching(parsed, pattern) {
    return parsed.errors.filter(error => pattern.test(error));
}

test("parseSpec: a valid file parses with flattened checks carrying chunkId", () => {
    const parsed = parseSpec(specDoc(doc => {
        doc.blockers = [{ check: "A1", reason: "needs a fix", tried: "ran it twice" }];
        doc.notes = ["2026-12-10 A1 script: scoped 'Open' to the new row (selector fix only)."];
    }));
    assert.equal(parsed.ok, true, parsed.error);
    assert.deepStrictEqual(parsed.errors, []);
    assert.deepStrictEqual(parsed.warnings, []);
    assert.equal(parsed.status, "approved");
    assert.equal(parsed.outcome, "Staff track service requests from open to closed.");
    assert.deepStrictEqual(parsed.chunks.map(chunk => chunk.id), ["C1"]);
    assert.deepStrictEqual(parsed.checks.map(check => check.id), ["A1", "A9"]);
    assert.deepStrictEqual(parsed.checks.map(check => check.chunkId), ["C1", "C1"]);
    assert.equal(parsed.checks[0].scriptError, null);
    assert.match(parsed.checks[0].scriptDigest, /^[0-9a-f]{64}$/);
    assert.equal(parsed.checks[1].script, null);
    assert.deepStrictEqual(parsed.blockers, [{ check: "A1", reason: "needs a fix", tried: "ran it twice" }]);
    assert.deepStrictEqual(parsed.contracts, ["New request", "Customer email"]);
});

test("parseSpec: invalid JSON, wrong version, bad status, and empty outcome are errors", () => {
    const badJson = parseSpec("{ not json");
    assert.equal(badJson.ok, false);
    assert.ok(errorsMatching(badJson, /invalid JSON/).length, badJson.errors.join(" | "));
    assert.equal(badJson.raw, null);

    const version = parseSpec(specDoc(doc => { doc.version = 2; }));
    assert.equal(version.ok, false);
    assert.ok(errorsMatching(version, /version must be 1/).length);

    const status = parseSpec(specDoc(doc => { doc.status = "pending"; }));
    assert.equal(status.ok, false);
    assert.ok(errorsMatching(status, /status must be "draft" or "approved"/).length);
    assert.equal(status.status, null);

    const outcome = parseSpec(specDoc(doc => { doc.outcome = "  "; }));
    assert.equal(outcome.ok, false);
    assert.ok(errorsMatching(outcome, /outcome must be a non-empty string/).length);
});

test("parseSpec: chunks must be a non-empty array; each chunk needs a title and at least one check", () => {
    const missing = parseSpec(specDoc(doc => { delete doc.chunks; }));
    assert.equal(missing.ok, false);
    assert.ok(errorsMatching(missing, /chunks must be a non-empty array/).length);

    const empty = parseSpec(specDoc(doc => { doc.chunks = []; }));
    assert.equal(empty.ok, false);
    assert.ok(errorsMatching(empty, /chunks must be a non-empty array/).length);

    const noTitle = parseSpec(specDoc(doc => { doc.chunks[0].title = ""; }));
    assert.equal(noTitle.ok, false);
    assert.ok(errorsMatching(noTitle, /non-empty title/).length);

    const noChecks = parseSpec(specDoc(doc => { doc.chunks[0].checks = []; }));
    assert.equal(noChecks.ok, false);
    assert.ok(errorsMatching(noChecks, /at least one check/).length);
});

test("parseSpec: chunk and check ids must match the id regex and share one namespace", () => {
    const badChunkId = parseSpec(specDoc(doc => { doc.chunks[0].id = "1bad"; }));
    assert.equal(badChunkId.ok, false);
    assert.ok(errorsMatching(badChunkId, /invalid id/).length, badChunkId.errors.join(" | "));

    const badCheckId = parseSpec(specDoc(doc => { doc.chunks[0].checks[0].id = "bad id!"; }));
    assert.equal(badCheckId.ok, false);
    assert.ok(errorsMatching(badCheckId, /invalid id/).length);

    const dupCheck = parseSpec(specDoc(doc => { doc.chunks[0].checks[1].id = "A1"; }));
    assert.equal(dupCheck.ok, false);
    assert.ok(errorsMatching(dupCheck, /duplicate id "A1"/).length);

    const chunkCheckClash = parseSpec(specDoc(doc => { doc.chunks[0].checks[0].id = "C1"; }));
    assert.equal(chunkCheckClash.ok, false);
    assert.ok(errorsMatching(chunkCheckClash, /duplicate id "C1"/).length);

    const dupChunk = parseSpec(specDoc(doc => {
        doc.chunks.push({ id: "C1", title: "Again", dependsOn: [], checks: [{ id: "A2", sentence: "Second." }] });
    }));
    assert.equal(dupChunk.ok, false);
    assert.ok(errorsMatching(dupChunk, /duplicate id "C1"/).length);
});

test("parseSpec: checks need a non-empty sentence", () => {
    const parsed = parseSpec(specDoc(doc => { doc.chunks[0].checks[0].sentence = ""; }));
    assert.equal(parsed.ok, false);
    assert.ok(errorsMatching(parsed, /non-empty sentence/).length);
});

test("parseSpec: dependsOn must name existing chunks, never itself, and never cycle", () => {
    const unknown = parseSpec(specDoc(doc => { doc.chunks[0].dependsOn = ["C9"]; }));
    assert.equal(unknown.ok, false);
    assert.ok(errorsMatching(unknown, /dependsOn references unknown chunk "C9"/).length, unknown.errors.join(" | "));

    const self = parseSpec(specDoc(doc => { doc.chunks[0].dependsOn = ["C1"]; }));
    assert.equal(self.ok, false);
    assert.ok(errorsMatching(self, /depends on itself/).length);

    const cycle = parseSpec(specDoc(doc => {
        doc.chunks = [
            { id: "C1", title: "One", dependsOn: ["C2"], checks: [{ id: "A1", sentence: "One." }] },
            { id: "C2", title: "Two", dependsOn: ["C1"], checks: [{ id: "A2", sentence: "Two." }] }
        ];
    }));
    assert.equal(cycle.ok, false);
    assert.ok(errorsMatching(cycle, /cycle/).length, cycle.errors.join(" | "));
});

test("parseSpec: check scripts are validated exactly like GOAL.md scripts", () => {
    const cases = [
        [{ steps: [] }, /non-empty array/],
        [{ steps: [{ click: "Save" }], extra: true }, /unknown key/],
        [{ workflow: "mobile", steps: [{ click: "Save" }] }, /workflow must be/],
        [{ steps: [{ click: "Save" }], viewport: "tablet" }, /viewport must be/],
        [{ steps: [{ click: "Save" }], browser: "yes" }, /browser must be true or false/],
        [{ steps: [{}] }, /does nothing/],
        [{ steps: [{ click: "Save" }], initial: { page: "/x" } }, /initial\.expect/]
    ];
    for (const [script, pattern] of cases) {
        const parsed = parseSpec(specDoc(doc => { doc.chunks[0].checks[0].script = script; }));
        assert.equal(parsed.ok, false, JSON.stringify(script));
        assert.match(parsed.checks[0].scriptError || "", pattern, JSON.stringify(script));
    }
    const notObject = parseSpec(specDoc(doc => { doc.chunks[0].checks[0].script = "steps"; }));
    assert.equal(notObject.ok, false);
    assert.match(notObject.checks[0].scriptError, /must be a JSON object/);
});

test("parseSpec: blockers need an existing check id and non-empty reason and tried", () => {
    const unknown = parseSpec(specDoc(doc => { doc.blockers = [{ check: "A9x", reason: "r", tried: "t" }]; }));
    assert.equal(unknown.ok, false);
    assert.ok(errorsMatching(unknown, /references unknown check "A9x"/).length, unknown.errors.join(" | "));

    const emptyReason = parseSpec(specDoc(doc => { doc.blockers = [{ check: "A1", reason: " ", tried: "t" }]; }));
    assert.equal(emptyReason.ok, false);
    assert.ok(errorsMatching(emptyReason, /non-empty reason and tried/).length);

    const emptyTried = parseSpec(specDoc(doc => { doc.blockers = [{ check: "A1", reason: "r", tried: "" }]; }));
    assert.equal(emptyTried.ok, false);
    assert.ok(errorsMatching(emptyTried, /non-empty reason and tried/).length);

    const notArray = parseSpec(specDoc(doc => { doc.blockers = { A1: { reason: "r", tried: "t" } }; }));
    assert.equal(notArray.ok, false);
    assert.ok(errorsMatching(notArray, /blockers must be an array/).length);
});

test("parseSpec: approvedRisks/contracts/constraints/nonGoals/notes must be string arrays when present", () => {
    for (const key of ["approvedRisks", "contracts", "constraints", "nonGoals", "notes"]) {
        const notArray = parseSpec(specDoc(doc => { doc[key] = "nope"; }));
        assert.equal(notArray.ok, false, key);
        assert.ok(errorsMatching(notArray, new RegExp(key + " must be an array of strings")).length, key);

        const badEntry = parseSpec(specDoc(doc => { doc[key] = [42]; }));
        assert.equal(badEntry.ok, false, key);
        assert.ok(errorsMatching(badEntry, new RegExp(key + " must be an array of strings")).length, key);
    }
    const absent = parseSpec(specDoc(doc => { delete doc.contracts; delete doc.notes; }));
    assert.equal(absent.ok, true, absent.error);
    assert.deepStrictEqual(absent.contracts, []);
    assert.deepStrictEqual(absent.notes, []);
});

test("parseSpec warnings: draft status, more than 5 checks in a chunk, zero scripted checks, unknown keys", () => {
    const draft = parseSpec(specDoc(doc => { doc.status = "draft"; }));
    assert.equal(draft.ok, true);
    assert.ok(draft.warnings.some(warning => /status is draft/.test(warning)), draft.warnings.join(" | "));

    const many = parseSpec(specDoc(doc => {
        doc.chunks[0].checks = [1, 2, 3, 4, 5, 6].map(n => ({ id: "A" + n, sentence: "Check " + n + "." }));
    }));
    assert.ok(many.warnings.some(warning => /has 6 checks/.test(warning)), many.warnings.join(" | "));

    const reviewOnly = parseSpec(specDoc(doc => { delete doc.chunks[0].checks[0].script; }));
    assert.equal(reviewOnly.ok, true, reviewOnly.error);
    assert.ok(reviewOnly.warnings.some(warning =>
        warning === "no check is script-verified; the completion gate cannot verify anything"));

    const unknownKeys = parseSpec(specDoc(doc => { doc.surprise = true; doc.extra2 = 1; }));
    assert.ok(unknownKeys.warnings.some(warning => /unknown top-level key\(s\): surprise, extra2/.test(warning)),
        unknownKeys.warnings.join(" | "));
});

test("digestScript matches goal.js for the same script object (evidence stays valid)", () => {
    assert.equal(digestScript(SCRIPT), goalDigest(SCRIPT));
    const parsed = parseSpec(specDoc());
    assert.equal(parsed.checks[0].scriptDigest, goalDigest(SCRIPT));
    assert.equal(parsed.checks[0].scriptDigest,
        goalDigest({ steps: [{ expect: ["Request saved"], click: "New request" }], workflow: "console" }));
});

test("readSpec: absent spec.json is null; present spec.json carries its path; unreadable is an error shape", () => {
    assert.equal(SPEC_FILE, "spec.json");
    const absent = tmpWorkspace();
    assert.equal(readSpec(absent), null);
    fs.rmSync(absent, { recursive: true, force: true });

    const ws = tmpWorkspace({ "spec.json": specDoc(doc => { doc.status = "draft"; }) });
    const parsed = readSpec(ws);
    assert.equal(parsed.status, "draft");
    assert.equal(parsed.path, path.join(ws, "spec.json"));
    fs.rmSync(ws, { recursive: true, force: true });

    const dirWs = tmpWorkspace();
    fs.mkdirSync(path.join(dirWs, "spec.json"));
    const broken = readSpec(dirWs);
    assert.equal(broken.ok, false);
    assert.ok(broken.errors.some(error => /Cannot read spec\.json/.test(error)), broken.errors.join(" | "));
    fs.rmSync(dirWs, { recursive: true, force: true });
});

function evidenceRow(checkId, digest) {
    return {
        tool: "pal_exercise", palGuid: "PAL-1", successful: true, check: checkId, scriptDigest: digest,
        marker: "M1", sourceDigest: "SRC1"
    };
}

const RECORD = { palGuid: "PAL-1", lastModifiedDate: "M1", localHash: "SRC1" };

test("checkEvidence: verified only with matching evidence for the pushed source", () => {
    const parsed = parseSpec(specDoc());
    const digest = parsed.checks[0].scriptDigest;
    const verified = checkEvidence(parsed, RECORD, [evidenceRow("A1", digest)]);
    assert.deepStrictEqual(verified.map(row => [row.id, row.scripted, row.verified, row.blocked]),
        [["A1", true, true, false], ["A9", false, false, false]]);

    const stale = checkEvidence(parsed, RECORD, [evidenceRow("A1", "0".repeat(64))]);
    assert.equal(stale[0].verified, false);

    const wrongSource = checkEvidence(parsed, RECORD,
        [Object.assign(evidenceRow("A1", digest), { sourceDigest: "OTHER" })]);
    assert.equal(wrongSource[0].verified, false);

    const noRecord = checkEvidence(parsed, null, [evidenceRow("A1", digest)]);
    assert.equal(noRecord[0].verified, false);
});

test("checkEvidence: an explicit blocker hands off instead of verifying", () => {
    const parsed = parseSpec(specDoc(doc => {
        doc.blockers = [{ check: "A1", reason: "server is down", tried: "ran twice" }];
    }));
    const rows = checkEvidence(parsed, RECORD, [evidenceRow("A1", parsed.checks[0].scriptDigest)]);
    assert.equal(rows[0].verified, false);
    assert.equal(rows[0].blocked, true);
    assert.equal(rows[0].reason, "server is down");
});

test("checkEvidence: unverified checks are blocked by a blocked dependency, direct and transitive", () => {
    const doc = {
        version: 1, status: "approved", outcome: "Three chunks.",
        chunks: [
            { id: "C1", title: "Foundation", dependsOn: [], checks: [{ id: "A1", sentence: "One.", script: SCRIPT }] },
            { id: "C2", title: "Middle", dependsOn: ["C1"], checks: [{ id: "A2", sentence: "Two.", script: SCRIPT }] },
            { id: "C3", title: "Top", dependsOn: ["C2"], checks: [{ id: "A3", sentence: "Three.", script: SCRIPT }] }
        ],
        blockers: [{ check: "A1", reason: "server is down", tried: "ran twice" }]
    };
    const parsed = parseSpec(JSON.stringify(doc));
    assert.equal(parsed.ok, true, parsed.error);
    const rows = checkEvidence(parsed, RECORD, []);
    const byId = Object.fromEntries(rows.map(row => [row.id, row]));
    assert.equal(byId.A1.blocked, true);
    assert.equal(byId.A1.reason, "server is down");
    assert.equal(byId.A2.blocked, true);
    assert.equal(byId.A2.reason, "depends on C1");
    assert.equal(byId.A3.blocked, true);
    assert.equal(byId.A3.reason, "depends on C1");
});

test("checkEvidence: verified checks are never marked blocked by a dependency", () => {
    const doc = {
        version: 1, status: "approved", outcome: "Two chunks.",
        chunks: [
            { id: "C1", title: "Foundation", dependsOn: [], checks: [{ id: "A1", sentence: "One.", script: SCRIPT }] },
            { id: "C2", title: "Next", dependsOn: ["C1"], checks: [{ id: "A2", sentence: "Two.", script: SCRIPT }] }
        ],
        blockers: [{ check: "A1", reason: "server is down", tried: "ran twice" }]
    };
    const parsed = parseSpec(JSON.stringify(doc));
    const rows = checkEvidence(parsed, RECORD, [evidenceRow("A2", goalDigest(SCRIPT))]);
    const a2 = rows.find(row => row.id === "A2");
    assert.equal(a2.verified, true);
    assert.equal(a2.blocked, false);
});

test("lintSpec: draft and no-script warnings, script errors, and step-linter severities", () => {
    const draft = lintSpec(specDoc(doc => { doc.status = "draft"; delete doc.chunks[0].checks[0].script; }));
    assert.ok(draft.some(finding => finding.severity === "warn" && /status is draft/.test(finding.message)));
    assert.ok(draft.some(finding => finding.severity === "warn" && /no check is script-verified/.test(finding.message)));

    const invalid = lintSpec(specDoc(doc => { doc.chunks[0].checks[0].script = { steps: [] }; }));
    assert.ok(invalid.some(finding => finding.severity === "error" && finding.check === "A1" &&
        /non-empty array/.test(finding.message)), JSON.stringify(invalid));

    const errorStep = lintSpec(specDoc(doc => {
        doc.chunks[0].checks[0].script = { steps: [{ click: "Delete" }] };
    }));
    assert.ok(errorStep.some(finding => finding.severity === "error" && finding.check === "A1" &&
        /appears in every row/.test(finding.message)), JSON.stringify(errorStep));

    const warningStep = lintSpec(specDoc(doc => {
        doc.chunks[0].checks[0].script = { steps: [{ click: "Save", within: "div:has-text(\"thing\")" }] };
    }));
    assert.ok(warningStep.some(finding => finding.severity === "warn" && finding.check === "A1" &&
        /:has-text/.test(finding.message)), JSON.stringify(warningStep));

    assert.match(formatSpecLint([]), /^SPEC LINT: 0 error, 0 warn — clean\.$/);
    const formatted = formatSpecLint(lintSpec("{ nope"));
    assert.match(formatted, /^SPEC LINT: 1 error, 0 warn\./);
    assert.match(formatted, /\[error\] spec\.json: invalid JSON/);
});

const GOAL_FIXTURE = [
    "# GOAL — Camera desk", "",
    "status: approved", "",
    "## Outcome",
    "Ship the camera request flow.", "",
    "## Fixed contracts",
    "- New request",
    "* Customer email", "",
    "## Acceptance checks", "",
    "### A1 — Create a request",
    "A request is created and appears in the list.", "",
    "```json",
    "{ \"workflow\": \"console\", \"steps\": [ { \"click\": \"New request\", \"expect\": [\"Request saved\"] } ] }",
    "```", "",
    "### A2 — Looks professional",
    "A human judges the screen professional.", "",
    "## Constraints",
    "No production writes.",
    "- No deletes", "",
    "## Non-goals",
    "- Billing", "",
    "## Blockers",
    "- BLOCKED A2: owner must judge the screen || tried: captured desktop and mobile screenshots",
    ""
].join("\n");

test("migrateText: GOAL.md becomes a valid spec.json with the same ids and digests", () => {
    const goal = parseGoal(GOAL_FIXTURE);
    assert.equal(goal.ok, true, goal.error);
    const output = migrateText(GOAL_FIXTURE, "2026-12-10T12:00:00Z");
    assert.ok(output.endsWith("\n"));
    const parsed = parseSpec(output);
    assert.equal(parsed.ok, true, parsed.error);
    assert.equal(parsed.status, "approved");
    assert.equal(parsed.outcome, "Ship the camera request flow.");
    assert.deepStrictEqual(parsed.contracts, ["New request", "Customer email"]);
    assert.deepStrictEqual(parsed.constraints, ["No production writes.", "No deletes"]);
    assert.deepStrictEqual(parsed.nonGoals, ["Billing"]);
    assert.deepStrictEqual(parsed.chunks.map(chunk => [chunk.id, chunk.title]),
        [["C1", "Migrated checks"]]);
    assert.deepStrictEqual(parsed.checks.map(check => check.id), ["A1", "A2"]);
    assert.deepStrictEqual(parsed.checks.map(check => check.sentence),
        goal.checks.map(check => check.sentence));
    assert.deepStrictEqual(parsed.checks.map(check => check.scriptDigest),
        goal.checks.map(check => check.scriptDigest));
    assert.deepStrictEqual(parsed.blockers, [
        { check: "A2", reason: "owner must judge the screen", tried: "captured desktop and mobile screenshots" }
    ]);
    assert.deepStrictEqual(parsed.notes, ["Migrated from GOAL.md on 2026-12-10."]);
});

test("migrateWorkspace: writes spec.json, keeps GOAL.md, and refuses when spec.json exists or GOAL.md is missing/unparseable", () => {
    const ws = tmpWorkspace({ "GOAL.md": GOAL_FIXTURE });
    const result = migrateWorkspace(ws);
    assert.equal(result.specPath, path.join(ws, "spec.json"));
    assert.ok(fs.existsSync(path.join(ws, "GOAL.md")), "GOAL.md must survive migration");
    const migrated = readSpec(ws);
    assert.equal(migrated.ok, true, migrated.error);
    assert.deepStrictEqual(migrated.checks.map(check => check.id), ["A1", "A2"]);
    assert.throws(() => migrateWorkspace(ws), /already exists/);
    fs.rmSync(ws, { recursive: true, force: true });

    const absent = tmpWorkspace();
    assert.throws(() => migrateWorkspace(absent), /No GOAL\.md/);
    fs.rmSync(absent, { recursive: true, force: true });

    const broken = tmpWorkspace({ "GOAL.md": "# GOAL\n\n## Outcome\nNo status line.\n" });
    assert.throws(() => migrateWorkspace(broken), /did not parse/);
    assert.equal(fs.existsSync(path.join(broken, "spec.json")), false);
    fs.rmSync(broken, { recursive: true, force: true });
});

function specLintTool() {
    const tool = TOOLS.find(value => value.name === "pal_spec_lint");
    assert.ok(tool, "missing pal_spec_lint");
    return tool;
}

test("pal_spec_lint: an absent spec.json is reported without an error", async () => {
    const ws = tmpWorkspace();
    const result = await specLintTool().run({ workspaceDir: ws }, {});
    assert.equal(result.ran, true);
    assert.deepStrictEqual(result.findings, []);
    assert.equal(result.errors, 0);
    assert.equal(result.warnings, 0);
    assert.match(result.message, /No spec\.json/);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("pal_spec_lint: a valid spec.json is clean", async () => {
    const ws = tmpWorkspace({ "spec.json": specDoc() });
    const result = await specLintTool().run({ workspaceDir: ws }, {});
    assert.equal(result.ran, true);
    assert.equal(result.errors, 0);
    assert.equal(result.warnings, 0);
    assert.match(result.message, /SPEC LINT: 0 error, 0 warn — clean\./);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("pal_spec_lint: findings and summary come from spec.json (draft + review-only ported from pal_goal_lint)", async () => {
    const ws = tmpWorkspace({
        "spec.json": specDoc(doc => { doc.status = "draft"; delete doc.chunks[0].checks[0].script; })
    });
    const result = await specLintTool().run({ workspaceDir: ws }, {});
    assert.equal(result.ran, true);
    assert.equal(result.errors, 0);
    assert.ok(result.warnings >= 2);
    assert.match(result.message, /SPEC LINT: 0 error, 2 warn/);
    assert.match(result.message, /\[warn\] spec\.json: status is draft/);
    assert.match(result.message, /no check is script-verified/);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("pal_spec_lint: an invalid spec.json reports errors", async () => {
    const ws = tmpWorkspace({ "spec.json": specDoc(doc => { doc.version = 2; }) });
    const result = await specLintTool().run({ workspaceDir: ws }, {});
    assert.equal(result.ran, true);
    assert.equal(result.errors, 1);
    assert.match(result.message, /version must be 1/);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("CLI spec lint: exit 0 on a valid file, 1 on errors and on a missing file; usage names spec lint", async () => {
    assert.match(USAGE, /palsync spec lint/);
    assert.match(USAGE, /palsync spec migrate/);
    assert.doesNotMatch(USAGE, /goal-lint/);

    const ok = tmpWorkspace({ "spec.json": specDoc() });
    assert.equal(await syncRun("spec", ["lint", "--dir", ok]), 0);
    fs.rmSync(ok, { recursive: true, force: true });

    const bad = tmpWorkspace({ "spec.json": specDoc(doc => { doc.version = 2; }) });
    assert.equal(await syncRun("spec", ["lint", "--dir", bad]), 1);
    fs.rmSync(bad, { recursive: true, force: true });

    const warnOnly = tmpWorkspace({ "spec.json": specDoc(doc => { doc.status = "draft"; }) });
    assert.equal(await syncRun("spec", ["lint", "--dir", warnOnly]), 0);
    fs.rmSync(warnOnly, { recursive: true, force: true });

    const absent = tmpWorkspace();
    assert.equal(await syncRun("spec", ["lint", "--dir", absent]), 1);
    fs.rmSync(absent, { recursive: true, force: true });

    assert.equal(await syncRun("spec", ["--dir", ok]), 1);
});

test("parseSpec: null fill/params/initial.params are script errors, not throws (GOAL.md shares the guard)", () => {
    const cases = [
        [{ click: "Save", fill: null }, /step 1 fill must be an object/],
        [{ action: "openThing", params: null }, /step 1 params must be an object/]
    ];
    for (const [step, pattern] of cases) {
        const parsed = parseSpec(specDoc(doc => { doc.chunks[0].checks[0].script = { steps: [step] }; }));
        assert.equal(parsed.ok, false, JSON.stringify(step));
        assert.match(parsed.checks[0].scriptError || "", pattern, JSON.stringify(step));
    }
    const initial = parseSpec(specDoc(doc => {
        doc.chunks[0].checks[0].script = { steps: [{ click: "Save" }], initial: { expect: ["Hi"], params: null } };
    }));
    assert.equal(initial.ok, false);
    assert.match(initial.checks[0].scriptError || "", /initial\.params must be an object/);

    const goalText = "# GOAL\n\nstatus: approved\n\n## Outcome\nX.\n\n## Acceptance checks\n\n" +
        "### A1 — T\nS.\n\n```json\n{\"steps\":[{\"click\":\"Save\",\"fill\":null}]}\n```\n";
    assert.match(parseGoal(goalText).checks[0].scriptError || "", /step 1 fill must be an object/);
});

test("parseSpec: a non-string id object formats without throwing", () => {
    const parsed = parseSpec(specDoc(doc => { doc.chunks[0].id = { toString: null }; }));
    assert.equal(parsed.ok, false);
    assert.ok(parsed.errors.some(error => /invalid id/.test(error) && /\{"toString":null\}/.test(error)),
        parsed.errors.join(" | "));
    const findings = lintSpec(specDoc(doc => { doc.chunks[0].checks[0].id = { toString: null }; }));
    assert.ok(findings.some(finding => finding.severity === "error" && /invalid id/.test(finding.message)));
});

test("lintSpec: an unknown dependsOn id containing the old script-error text is still reported", () => {
    const tricky = "C9 has an invalid script: boom";
    const parsed = parseSpec(specDoc(doc => { doc.chunks[0].dependsOn = [tricky]; }));
    assert.ok(parsed.errors.some(error => /dependsOn references unknown chunk/.test(error) && error.includes(tricky)),
        parsed.errors.join(" | "));
    const findings = lintSpec(specDoc(doc => { doc.chunks[0].dependsOn = [tricky]; }));
    assert.ok(findings.some(finding => /dependsOn references unknown chunk/.test(finding.message) &&
        finding.message.includes(tricky)), JSON.stringify(findings));
});

test("parseSpec: a 10000-chunk acyclic dependsOn chain parses iteratively", () => {
    const count = 10000;
    const chunks = [];
    for (let n = 1; n <= count; n++) {
        chunks.push({
            id: "C" + n, title: "Chunk " + n,
            dependsOn: n > 1 ? ["C" + (n - 1)] : [],
            checks: [{ id: "A" + n, sentence: "Check " + n + "." }]
        });
    }
    const parsed = parseSpec(JSON.stringify({ version: 1, status: "approved", outcome: "Deep chain.", chunks }));
    assert.equal(parsed.chunks.length, count);
    assert.equal(parsed.ok, true, (parsed.error || "").slice(0, 200));
});

test("migrateText: a check with an invalid script refuses migration and names the check and error", () => {
    const brokenGoal = GOAL_FIXTURE.replace(
        "{ \"workflow\": \"console\", \"steps\": [ { \"click\": \"New request\", \"expect\": [\"Request saved\"] } ] }",
        "{ \"steps\": [] }");
    assert.notEqual(brokenGoal, GOAL_FIXTURE);
    let thrown = null;
    try { migrateText(brokenGoal, "2026-12-10T00:00:00Z"); } catch (e) { thrown = e; }
    assert.ok(thrown, "migration must refuse an invalid script instead of dropping it");
    assert.match(thrown.message, /A1/);
    assert.match(thrown.message, /non-empty array/);

    const ws = tmpWorkspace({ "GOAL.md": brokenGoal });
    assert.throws(() => migrateWorkspace(ws), /A1/);
    assert.equal(fs.existsSync(path.join(ws, "spec.json")), false);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("migrateText: a legacy check id C1 keeps its id and digest; the chunk picks the first unused id", () => {
    const legacy = GOAL_FIXTURE.replace("### A1 — Create a request", "### C1 — Create a request")
        .replace("### A2 — Looks professional", "### A2 — Looks professional");
    const goal = parseGoal(legacy);
    assert.equal(goal.ok, true, goal.error);
    const parsed = parseSpec(migrateText(legacy, "2026-12-10T00:00:00Z"));
    assert.equal(parsed.ok, true, parsed.error);
    assert.deepStrictEqual(parsed.checks.map(check => check.id), ["C1", "A2"]);
    assert.deepStrictEqual(parsed.checks.map(check => check.scriptDigest),
        goal.checks.map(check => check.scriptDigest));
    assert.equal(parsed.chunks[0].id, "C2");
    assert.equal(parsed.checks[0].chunkId, "C2");
});

test("migrateText: existing ## Notes lines carry into spec.json notes before the migration note", () => {
    const withNotes = GOAL_FIXTURE + "\n## Notes\n- First legacy note.\nSecond legacy line.\n";
    const parsed = parseSpec(migrateText(withNotes, "2026-12-10T00:00:00Z"));
    assert.equal(parsed.ok, true, parsed.error);
    assert.deepStrictEqual(parsed.notes, [
        "First legacy note.", "Second legacy line.", "Migrated from GOAL.md on 2026-12-10."
    ]);
});

// A dangling symlink at spec.json must be refused (flag wx), never followed to its target.
test("migrateWorkspace: a dangling symlink at spec.json is refused and its target is not created", { skip: process.platform === "win32" }, () => {
    const ws = tmpWorkspace({ "GOAL.md": GOAL_FIXTURE });
    const target = path.join(ws, "elsewhere.json");
    fs.symlinkSync(target, path.join(ws, "spec.json"));
    assert.throws(() => migrateWorkspace(ws), /already exists/);
    assert.equal(fs.existsSync(target), false, "symlink target must not be created");
    assert.ok(fs.lstatSync(path.join(ws, "spec.json")).isSymbolicLink());
    assert.ok(fs.existsSync(path.join(ws, "GOAL.md")));
    fs.rmSync(ws, { recursive: true, force: true });
});

test("CLI spec migrate: writes spec.json and refuses a second run", async () => {
    const ws = tmpWorkspace({ "GOAL.md": GOAL_FIXTURE });
    assert.equal(await syncRun("spec", ["migrate", "--dir", ws]), 0);
    assert.ok(fs.existsSync(path.join(ws, "spec.json")));
    assert.ok(fs.existsSync(path.join(ws, "GOAL.md")));
    assert.equal(await syncRun("spec", ["migrate", "--dir", ws]), 1);
    fs.rmSync(ws, { recursive: true, force: true });
});

// Live session: after migrate, spec.json stayed untracked and the agent did not know GOAL.md was dead.
test("CLI spec migrate: tells the agent to commit spec.json and that GOAL.md is no longer read", async () => {
    const ws = tmpWorkspace({ "GOAL.md": GOAL_FIXTURE });
    const logged = [];
    const oldLog = console.log;
    console.log = value => logged.push(String(value));
    try { assert.equal(await syncRun("spec", ["migrate", "--dir", ws]), 0); }
    finally { console.log = oldLog; }
    const out = logged.join("\n");
    assert.match(out, /commit spec\.json/i);
    assert.match(out, /GOAL\.md is no longer read/);
    fs.rmSync(ws, { recursive: true, force: true });
});
