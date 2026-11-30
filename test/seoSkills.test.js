"use strict";
// Structural gate on the bundled AuditHelm/SEO workflow skills: every tool and CLI subcommand they
// name must exist, they must stay one-site-per-workspace, and the shared rules must live in one file.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const SKILLS = path.join(__dirname, "..", "bundled-context", "skills");
const RULES_FILE = path.join(SKILLS, "shared", "references", "seo-rules.md");
const SEO_SKILLS = ["seo-triage", "seo-striking", "seo-fix", "seo-geo", "seo-verify"];
const NEW_SKILLS = ["audithelm-init", ...SEO_SKILLS];

const read = file => fs.readFileSync(file, "utf8");
const skillText = name => read(path.join(SKILLS, name, "SKILL.md"));
const texts = () => NEW_SKILLS.map(name => ({ name, text: skillText(name) }))
    .concat([{ name: "shared/references/seo-rules.md", text: read(RULES_FILE) }]);

function usageSubcommands(usage, group) {
    const re = new RegExp("palsync " + group + " ([a-z-]+)", "g");
    return new Set([...usage.matchAll(re)].map(m => m[1]));
}

test("every new skill exists with name/description frontmatter", () => {
    for (const name of NEW_SKILLS) {
        const text = skillText(name);
        assert.match(text, new RegExp("^---\\nname: " + name + "\\n"), name + " frontmatter name");
        assert.match(text, /^description: "\/[a-z-]+/m, name + " description names its slash command");
    }
    assert.match(skillText("audithelm-init"), /^description: "\/audithelm-init/m);
});

test("every audithelm_* tool and palsync audithelm|seo subcommand named in the skills exists", () => {
    const { AUDITHELM_TOOLS } = require("../src/mcp/audithelmTools");
    const tools = new Set(AUDITHELM_TOOLS.map(t => t.name));
    const audithelm = usageSubcommands(require("../src/cli/audithelmCommand").USAGE, "audithelm");
    const seo = usageSubcommands(require("../src/cli/seoCommand").USAGE, "seo");
    assert.ok(audithelm.has("login") && seo.has("drift"), "usage parsing found the subcommands");
    for (const { name, text } of texts()) {
        for (const m of text.matchAll(/audithelm_[a-z_]+/g)) {
            assert.ok(tools.has(m[0]), name + " names unknown tool " + m[0]);
        }
        for (const m of text.matchAll(/palsync audithelm ([a-z-]+)/g)) {
            assert.ok(audithelm.has(m[1]), name + " names unknown subcommand audithelm " + m[1]);
        }
        for (const m of text.matchAll(/palsync seo ([a-z-]+)/g)) {
            assert.ok(seo.has(m[1]), name + " names unknown subcommand seo " + m[1]);
        }
        // `triage|striking-distance|...` alternations: each alternative must exist too.
        for (const m of text.matchAll(/palsync audithelm ([a-z-]+(?:\|[a-z-]+)+)/g)) {
            for (const sub of m[1].split("|")) assert.ok(audithelm.has(sub), name + " names unknown subcommand " + sub);
        }
    }
});

test("the fix-data tools and subcommands exist (link checks, page facts, requirements)", () => {
    const { AUDITHELM_TOOLS } = require("../src/mcp/audithelmTools");
    const tools = new Set(AUDITHELM_TOOLS.map(t => t.name));
    const audithelm = usageSubcommands(require("../src/cli/audithelmCommand").USAGE, "audithelm");
    for (const name of ["audithelm_link_checks", "audithelm_page_facts", "audithelm_requirements"]) {
        assert.ok(tools.has(name), "missing tool " + name);
    }
    for (const sub of ["link-checks", "page-facts", "requirements"]) {
        assert.ok(audithelm.has(sub), "missing subcommand audithelm " + sub);
    }
});

test("no new skill mentions sites.json, seo-ops, or a clientId argument", () => {
    for (const { name, text } of texts()) {
        assert.doesNotMatch(text, /sites\.json/, name + " must not mention sites.json");
        assert.doesNotMatch(text, /seo-ops/, name + " must not mention seo-ops");
        assert.doesNotMatch(text, /\{clientId/, name + " must use the linked client, not a clientId argument");
    }
});

test("every SEO skill links the shared rules and points to /audithelm-init when unlinked", () => {
    for (const name of SEO_SKILLS) {
        const text = skillText(name);
        assert.match(text, /\.\.\/shared\/references\/seo-rules\.md/, name + " links the shared rules");
        assert.match(text, /\/audithelm-init/, name + " points to /audithelm-init");
        assert.doesNotMatch(text, /PROPOSED DIFF: </, name + " does not repeat the diff-gating template");
    }
});

test("the shared rules hold diff gating, the rubric, and the data rules once", () => {
    const rules = read(RULES_FILE);
    for (const needle of ["FILE: ", "ISSUE: ", "PROPOSED DIFF: ", "WHY: ", "explicit approval", "One site",
        "**Observation:**", "**Dependency:**", "**Failure check:**", "**Leading indicator:**",
        "seo agentic", "dynamic", "aggregateRating", "labState === \"complete\"", "groupedByPage: true",
        "groupedByPage: false", "invalid_input", "unknown_action", "Awaiting platform", "already_running",
        ".palsync/seo-baseline.json", ".palsync/seo-context.md", ".palsync/seo-reports/"]) {
        assert.ok(rules.includes(needle), "seo-rules.md must include " + needle);
    }
    for (const { name, text } of texts()) {
        if (name.startsWith("shared/")) continue;
        assert.doesNotMatch(text, /\*\*Leading indicator:\*\*/, name + " must not repeat the rubric definitions");
    }
});

test("only seo-verify runs a recheck", () => {
    for (const name of NEW_SKILLS) {
        const runs = /audithelm_recheck|palsync audithelm recheck/.test(skillText(name));
        assert.equal(runs, name === "seo-verify", name + (runs ? " must not" : " must") + " run a recheck");
    }
});

test("audithelm-init covers every setup step and never asks for a secret in chat", () => {
    const text = skillText("audithelm-init");
    for (const needle of ["palsync audithelm status --json", "select:mcp__t3-code__request_secret",
        "delivery: \"file\"", "palsync audithelm login --api-key-file", "own terminal",
        "palsync audithelm clients --json", "--user-file", "--pass-file", "palsync audithelm link --domain",
        "palsync audithelm link <clientId>", "structured question", "add the site as a client",
        "palsync seo drift --snapshot --baseline .palsync/seo-baseline.json --dir .",
        ".palsync/seo-context.md", "Competitors", "Claims to avoid", "audithelm_triage", "5 lines"]) {
        assert.ok(text.includes(needle), "audithelm-init must cover " + needle);
    }
    assert.match(text, /never ask for a key, user, or password in chat/i);
    assert.doesNotMatch(text, /paste (your|the) (api )?key/i);
});
