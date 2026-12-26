"use strict";
// The Build Mode setting: Planned leaves the injected instructions as they were, Quick replaces
// the plan-and-test wording.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const policy = require("../src/core/policy");
const contextInject = require("../src/launcher/contextInject");
const { QUICK_EDITS } = require("../src/launcher/buildMode");

const BUNDLE = path.join(__dirname, "..", "bundled-context");

test("every Quick replacement still matches the bundled text", () => {
    for (const [file, edits] of Object.entries(QUICK_EDITS)) {
        const text = fs.readFileSync(path.join(BUNDLE, file), "utf8");
        for (const [from] of edits) assert.ok(text.includes(from), file + " no longer contains: " + from);
    }
});

test("build defaults to planned, and env and saved values override it", () => {
    assert.equal(policy.resolve(() => undefined, {}).build, "planned");
    assert.equal(policy.resolve(key => key === "build" ? "quick" : undefined, {}).build, "quick");
    assert.equal(policy.resolve(() => "quick", { PALSYNC_BUILD: "planned" }).build, "planned");
    assert.throws(() => policy.set("build", "slow", () => {}), /Invalid build/);
});

test("a Quick build asks only for one look after the push", () => {
    const plan = policy.plan({ build: "quick", verification: "thorough", risk: "high",
        surface: true, behavior: true, hasBaseline: true });
    assert.deepEqual(plan.steps.filter(s => s.run).map(s => s.id), ["static", "push", "render"]);
});

test("injecting Quick rewrites the workspace instructions, and Planned restores them", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "palsync-build-mode-"));
    const read = rel => fs.readFileSync(path.join(dir, ".claude", rel), "utf8");
    const bundled = fs.readFileSync(path.join(BUNDLE, "skills", "pal-loop", "SKILL.md"), "utf8");
    try {
        await contextInject.inject(dir, { policy: Object.assign({}, policy.DEFAULTS, { build: "quick" }) });
        assert.match(read("rules/palsync.md"), /## Build mode: Quick/);
        assert.doesNotMatch(read("rules/palsync.md"), /for a new pal from scratch/);
        assert.match(read("skills/pal-loop/SKILL.md"), /does NOT load this/);

        await contextInject.inject(dir, { policy: policy.DEFAULTS });
        assert.doesNotMatch(read("rules/palsync.md"), /Build mode: Quick/);
        assert.match(read("rules/palsync.md"), /for a new pal from scratch/);
        assert.equal(read("skills/pal-loop/SKILL.md"), bundled);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
