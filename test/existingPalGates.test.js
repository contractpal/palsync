"use strict";

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");

const SKILLS = path.join(__dirname, "..", "bundled-context", "skills");
const { lintSpec } = require("../src/core/spec");
const palFix = fs.readFileSync(path.join(SKILLS, "pal-fix", "SKILL.md"), "utf8");
const palLoop = fs.readFileSync(path.join(SKILLS, "pal-loop", "SKILL.md"), "utf8");
const palReview = fs.readFileSync(path.join(SKILLS, "pal-review", "SKILL.md"), "utf8");
const workflow = fs.readFileSync(path.join(SKILLS, "palbuilder-workflow", "SKILL.md"), "utf8");
const consoleWorkflow = fs.readFileSync(path.join(SKILLS, "palbuilder-workflow", "references", "console.md"), "utf8");
const es3 = fs.readFileSync(path.join(SKILLS, "palbuilder-core", "references", "es3-cheatsheet.md"), "utf8");
const data = fs.readFileSync(path.join(SKILLS, "palbuilder-data", "SKILL.md"), "utf8");
const datasets = fs.readFileSync(path.join(SKILLS, "palbuilder-data", "references", "datasets.md"), "utf8");
const frontend = fs.readFileSync(path.join(SKILLS, "palbuilder-frontend", "SKILL.md"), "utf8");
const exerciseAuthoring = fs.readFileSync(path.join(SKILLS, "shared", "references", "exercise-authoring.md"), "utf8");
// The contract plus its path-scoped code rule (loaded whenever pal code is touched).
const routing = ["CLAUDE.md", "rules/code.md"]
    .map(f => fs.readFileSync(path.join(__dirname, "..", "bundled-context", f), "utf8")).join("\n");
const verifyMechanics = fs.readFileSync(path.join(SKILLS, "pal-loop", "references", "verify-mechanics.md"), "utf8");
const verificationPolicy = fs.readFileSync(path.join(SKILLS, "shared", "references", "verification.md"), "utf8");
const execute = fs.readFileSync(path.join(SKILLS, "pal-loop", "references", "execute.md"), "utf8");
const specReview = fs.readFileSync(path.join(SKILLS, "pal-loop", "references", "spec-review.md"), "utf8");

test("pal-fix proves the fix proportionally instead of running the whole ladder", () => {
    assert.match(palFix, /Verification is proportional, not optional/, "pal-fix defers to the policy");
    assert.match(palFix, /shared\/references\/verification\.md/, "pal-fix points at the one policy");
    for (const tool of ["pal_push", "pal_test", "pal_screenshot", "pal_exercise", "pal_regression"]) {
        assert.match(palFix, new RegExp(tool), "pal-fix must still name " + tool);
    }
    assert.match(palFix, /re-run the step-1 reproduction/, "fix proof must use the repro tool");
    assert.match(palFix, /Do not add unrelated screenshots, exercises, or server tests/,
        "an ordinary fix must not drag in unrelated proof");
    assert.match(palFix, /only when the fix reaches beyond itself/i,
        "regression must be conditional, not automatic");
    assert.match(palFix, /## The enhancement loop/);
    assert.match(palFix, /new page or screen, a new dataset or schema change[\s\S]*permission or security redesign[\s\S]*stays direct[\s\S]*\*\*confirm first\*\*/,
        "size alone does not escalate: risky direct changes confirm first");
});

test("the direct method is the default; a written spec.json is opt-in", () => {
    assert.match(palFix, /^description: "Default for any change to an existing pal/m,
        "pal-fix's description routes ordinary work to it");
    assert.match(palFix, /## Use pal-loop instead only when/);
    assert.match(palFix, /user asks for a spec, plan, or a written contract/);
    assert.match(palFix, /State the done-when checks/, "direct work still states checks before building");
    assert.match(palFix, /Confirm first, in one short message/, "schema/destructive/permission changes confirm once");
    assert.match(palLoop, /^description: "Use for large or long autonomous Pal builds/m,
        "pal-loop takes the spec triggers");
    assert.match(palLoop, /'spec out', 'plan this pal', 'interview me'/, "pal-loop owns the spec triggers");
    assert.match(palLoop, /one message/, "no long interview: pal-loop sends one proposal");
    assert.match(palLoop, /5\. Chunks:/, "the proposal carries the chunk list with check sentences");
    assert.ok(!fs.existsSync(path.join(SKILLS, "pal-spec")), "pal-spec must not ship as its own skill");
});

test("pal-init is gone from the bundled lifecycle", () => {
    assert.ok(!fs.existsSync(path.join(SKILLS, "pal-init")), "the pal-init skill must not ship");
    for (const [label, text] of [["pal-fix", palFix], ["pal-loop", palLoop], ["routing contract", routing]]) {
        assert.doesNotMatch(text, /pal-init/, label + " must not route work through pal-init");
    }
    assert.doesNotMatch(palLoop, /MAP\.md/, "existing-pal specs must not require or generate a MAP.md");
});

test("spec.json mode replaces the task table in every active lifecycle skill", () => {
    for (const [label, text] of [["pal-loop", palLoop], ["pal-review", palReview], ["routing", routing]]) {
        assert.doesNotMatch(text, /EXECUTION\.md|SPEC\.md|palsync task|session-summary|spec-lint|specLint/,
            label + " must not reference the retired task/spec machinery");
    }
    assert.match(palLoop, /^### 4\. Write spec\.json/m);
    assert.match(palLoop, /"version": 1/);
    assert.match(palLoop, /"chunks":/);
    assert.match(palLoop, /"approvedRisks":/);
    assert.match(palLoop, /"nonGoals":/);
    assert.match(palLoop, /`pal_spec_lint`/);
    assert.match(palLoop, /"status": "draft"/);
    assert.match(palLoop, /script-verified/);
    assert.match(palLoop, /review-only/);
    assert.match(palLoop, /1–5 checks per chunk/);
});

test("pal-loop reviews checks in a fresh context before the user approves", () => {
    assert.match(palLoop, /#####? 5\. Check review, then approval \(gate\)|## 5\. Check review/i);
    assert.match(palLoop, /references\/spec-review\.md/);
    assert.match(palLoop, /fresh-context review/);
    assert.match(palLoop, /When the user approves and wants the build,/);
    assert.match(palLoop, /keep `status: "draft"`, add a `notes` entry/);
    assert.match(palLoop, /Approved by the user on <date>; build not started/);
    assert.match(palLoop, /A \*\*draft\*\* spec whose `notes` say build not started/);
    assert.match(palLoop, /ask whether to build now; on\s*\n?\s*yes set `status: approved`, commit, and go to step 6/);
    assert.match(palLoop, /approval is the contract/);
    assert.match(palLoop, /Never weaken a check to pass/);
    assert.match(palLoop, /Never weaken or delete a check, or write a blocker, to finish faster/);
    assert.match(specReview, /Review the acceptance checks of a PalBuilder pal/);
    assert.match(specReview, /spec\.json/);
    assert.match(specReview, /Do not edit files/);
    assert.match(specReview, /`pal_spec_lint`/);
});

test("pal-loop builds with one writer, verifies in a fresh context, and stops after three rounds", () => {
    assert.match(palLoop, /approved `spec\.json` is the contract/);
    assert.match(palLoop, /One writer\s+at a time in a checkout/);
    assert.match(palLoop, /Reuse the \*\*same builder\*\* for fixes/);
    assert.match(palLoop, /\*\*new\*\* subagent with no conversation history/);
    assert.match(palLoop, /After \*\*three\*\* verify rounds/);
    assert.match(palLoop, /"blockers"/);
    assert.match(palLoop, /Never weaken a check to pass/);
    assert.match(palLoop, /Runtime tools verify the pushed version: push before runtime checks/);
    assert.match(palLoop, /off\*\* → no review; \*\*ask\*\* → offer a final review;/);
    assert.match(palLoop, /\*\*auto\*\* → the review above\./);
    assert.match(palLoop, /palsync completion check/);
    assert.match(palLoop, /Never stash, reset, or discard uncommitted work/,
        "pal-loop must commit a fresh spec approval, never stash it");
    assert.match(palLoop, /if the user asked only for\s*\n?\s*the spec or plan, not the build/,
        "a spec-only request keeps the spec draft instead of building");
    assert.match(palLoop, /keep `status: "draft"`, add a `notes` entry/,
        "spec-only runs record approval without approving the spec");
    assert.match(palLoop, /`approvedRisks` never replaces an operation's own confirmation gate/,
        "approved risks never bypass a typed confirmation gate");
    assert.match(palLoop, /never supply the phrase\s*\n?\s*yourself/,
        "the agent never supplies a confirmation phrase itself");
    assert.match(palLoop, /runs `pal_sync_datasets` with an explicit\s*\n?\s*`datasets` list of only the changed datasets the spec authorizes/,
        "builder syncs only the authorized changed datasets by explicit list");
    assert.match(palLoop, /skips blocked and\s*\n?\s*dependent-blocked checks/,
        "the final verifier skips blocked and dependent-blocked checks");
    assert.match(palLoop, /given only spec\.json, the\s*\n?\s*blocker list/,
        "verifier brief includes the blocker list");
    assert.match(palLoop, /return BLOCKED for those and do not send\s*\n?\s*them back to the builder/,
        "verifier returns BLOCKED for blocked checks");
    assert.match(palLoop, /return PASS\/FAIL\/BLOCKED per check/,
        "verifier result values include BLOCKED");
    assert.match(palLoop, /returns `REVIEW_FAILED` until a fresh PASS\s*\n?\s*review exists/,
        "auto review gates completion until a fresh PASS exists");
    assert.match(palLoop, /Run `palsync completion check` first\./,
        "step 9 runs the completion check first");
    assert.match(palLoop, /if it returns `REVIEW_FAILED`,\s*\n?\s*run one fresh-context `pal-review`/,
        "REVIEW_FAILED under auto triggers the fresh review");
    assert.match(palLoop, /then re-run `palsync completion check`\./,
        "completion check is re-run after the auto review");
});

test("the pal-loop sample spec.json passes lintSpec with no errors", () => {
    const match = palLoop.match(/```json\n([\s\S]*?)\n```/);
    assert.ok(match, "pal-loop must carry a JSON sample spec");
    const findings = lintSpec(match[1]);
    const errors = findings.filter(f => f.severity === "error");
    assert.deepEqual(errors, [], "sample spec must lint clean: " + JSON.stringify(errors));
    const parsed = JSON.parse(match[1]);
    const a1 = parsed.chunks[0].checks.find(c => c.id === "A1");
    assert.ok(a1.script.steps.length > 0, "sample A1 script must be runnable, not empty");
    assert.match(JSON.stringify(a1.script), /Open/, "sample script asserts the sentence end state");
    // `within` scopes the click target (exercise.js), so the sample opens the run-specific
    // request by its unique email and asserts Open in that request's own view.
    const last = a1.script.steps[a1.script.steps.length - 1];
    assert.equal(last.click, "request-{{runId}}@example.com",
        "sample A1 opens the run-specific request");
    assert.ok(last.expect.includes("Open"), "the opened request shows Open");
    assert.ok(a1.script.steps.every(step => !step.within || step.click),
        "every within scopes a click");
});

test("pal-loop loads execution and verification mechanics on demand", () => {
    assert.match(palLoop, /references\/execute\.md/);
    assert.match(palLoop, /references\/verify-mechanics\.md/);
    assert.match(palLoop, /shared\/references\/verification\.md/);
    for (const pattern of [/New pal — template copy/, /Restraint ladder/, /Prefactor when the structure fights the change/,
        /Multi-block edit re-read/]) {
        assert.match(execute, pattern);
    }
    assert.match(execute, /Copy: the words in `contracts`/);
    for (const pattern of [/Push \/ validate/, /WEB page checks/, /Screenshots/, /Exercises/, /Warnings/]) {
        assert.match(verifyMechanics, pattern);
    }
    assert.match(verifyMechanics, /to check is decided in/, "mechanics must not restate the policy");
    assert.match(verifyMechanics, /console-chrome-exception\.md/);
    assert.match(verificationPolicy, /do not call `pal_test` first/);
    assert.match(verificationPolicy, /With a spec\.json, the work is complete when every scripted acceptance check passes/);
});

test("review runs once at the end and never mid-build", () => {
    assert.match(palReview, /thorough \*\*final\*\* review[\s\S]*user requests it[\s\S]*Automatic/,
        "pal-review must identify itself as an optional or Automatic final review");
    assert.match(palReview, /never mid-build/);
    assert.match(palLoop, /### 9\. Done[\s\S]*Run `palsync completion check` first\./);
    assert.match(palLoop, /### 9\. Done[\s\S]*The `review` setting still applies/);
    for (const [label, text] of [["pal-loop", palLoop], ["routing", routing], ["verification policy", verificationPolicy]]) {
        assert.doesNotMatch(text, /review cadence|each-task|every-N|mandatory review|final reviewer/i,
            label + " must not revive the old review schedule");
    }
});

test("platform dialect guidance covers the equipment-checkout failure modes", () => {
    assert.match(consoleWorkflow, /var c, pal, page, payload, request, frag/);
    assert.match(consoleWorkflow, /pal = c\.getPal\(\)/);
    assert.match(consoleWorkflow, /var ds = pal\.getDataSet/);
    assert.match(workflow, /not automatically available magic globals/);

    assert.match(es3, /Global vs local variables/);
    assert.match(es3, /EL operators are not workflow JS functions/);
    assert.match(es3, /Unavailable String and Array prototype methods/);
    assert.match(es3, /text\.indexOf\(part\) >= 0/);

    assert.match(data, /c\.getDateUtil\(\)\.createDate\(\)/);
    assert.match(datasets, /deleteRecord.*primary-key id, not a record object/is);
    assert.match(datasets, /ds\.deleteRecord\(equipmentId\.toString\(\)\)/);

    assert.match(exerciseAuthoring, /tr:has\(\[data-label="Name"\]:has-text/);
    assert.match(exerciseAuthoring, /not rendered by the default fragment/);
    assert.match(exerciseAuthoring, /\| Delete \| — \| unique deleted value \|/);
    assert.match(palReview, /platform.*chrome/is);
    assert.match(palReview, /outside `#cp-root`/);

    assert.match(frontend, /Apache Commons JEXL/);
    assert.match(frontend, /\$\{info\.get\('first-name'\)\}/);
});

test("pal-loop retains structural-safety and verification invariants", () => {
    for (const [label, text] of [["pal-loop", palLoop], ["pal-fix", palFix]]) {
        assert.match(text, /pal_impact/, label + " must route impact analysis");
    }
    assert.match(palFix, /silent for new files/i, "impact analysis is silent for new files");
    assert.match(palLoop, /Review its diff yourself \(`git\s+diff`\)/);
    assert.match(palLoop, /A claim without tool evidence is not a pass/);
    assert.match(palLoop, /Never create or alter a dataset the spec says the pal only consumes/);
    assert.match(palLoop, /Never invent\s+PalBuilder syntax from generic web knowledge/);
});

test("CRUD gates route scoped record exercises and fresh re-review", () => {
    assert.match(palLoop, /references\/verify-mechanics\.md/, "pal-loop must load its verification owner");
    assert.match(verifyMechanics, /exercise-authoring\.md/, "verification must route exercise mechanics to their owner");
    for (const text of [exerciseAuthoring, palReview]) {
        assert.match(text, /\{\{runId\}\}/, "write verification must use unique run data");
        assert.match(text, /within/, "duplicate row actions must be scoped to the intended record");
    }
    assert.match(palReview, /shared wrapper/, "visual review must require a shared row-action wrapper");
    assert.match(palReview, /mutually exclusive|only actions valid|only the action valid/i,
        "visual review must reject conflicting state transitions");
    assert.match(palReview, /fresh session or subagent/);
    assert.match(palReview, /re-review/);
});

test("active instructions do not duplicate push validation, compile, or render passes", () => {
    for (const [label, text] of [["execute", execute]]) {
        assert.doesNotMatch(text, /pal_validate[^\n]*(?:→|before)[^\n]*pal_push|validate before every push/i,
            label + " must not require validate immediately before push");
    }
    assert.match(verificationPolicy, /do not call `pal_test` first/);
});

test("code-care wording stays pinned: prefactor question, advisory code health, leave-no-worse", () => {
    assert.match(palReview, /Code health \(advisory/);
    assert.match(palReview, /never changes the verdict/i);
    assert.match(palReview, /review brief's\s+DUPLICATE\s+CODE\s+block:\s+for\s+each\s+span,\s+note\s+a\s+shared\s+helper\/fragment\s+or\s+say\s+why\s+the\s+repetition\s+is\s+fine/);
    assert.match(palReview, /## Rules[\s\S]*I'd have done it differently/);
    assert.match(routing, /leave the code you touch no worse/i);
});

test("planning separates product authority from implementation; small enhancements stay lightweight", () => {
    assert.match(palLoop, /Ask about business policy; decide engineering defaults/);
    assert.match(palLoop, /HERE'S WHAT I'LL BUILD[\s\S]*I need your answer on/, "the proposal is a plain-English summary");
    assert.match(palLoop, /no dataset, workflow, or file\s+names/i);
    assert.match(palLoop, /change a check sentence, the outcome, a fixed contract, or `approvedRisks` without the\s+user/i);
    assert.match(palLoop, /Never change a check sentence, the outcome, a fixed contract/);
    assert.match(palLoop, /Never edit a check sentence, the outcome, a fixed contract, or `approvedRisks` without the user/);
    assert.match(execute, /Prefactor when the structure fights the change[\s\S]*Never refactor unrelated code/);
    assert.match(execute, /reread your diff[\s\S]*not a separate review/);
    assert.match(routing, /Comments say \*why\*, not \*what\*[\s\S]*1–2 lines/, "one comment rule, loaded with pal code");
    for (const [label, text] of [["pal-loop", palLoop], ["pal-fix", palFix], ["execute", execute]]) {
        assert.doesNotMatch(text, /Comments say/, label + " must not duplicate the comment rule");
    }
});
