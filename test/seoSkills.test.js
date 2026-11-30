"use strict";
// Structural gate on the bundled AuditHelm/SEO workflow skills: every tool and CLI subcommand they
// name must exist, they must stay one-site-per-workspace, and the shared rules must live in one file.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const SKILLS = path.join(__dirname, "..", "bundled-context", "skills");
const RULES_FILE = path.join(SKILLS, "shared", "references", "seo-rules.md");
const CLASSES_FILE = path.join(SKILLS, "shared", "references", "seo-autofix-classes.md");
const SEO_SKILLS = ["seo-triage", "seo-striking", "seo-fix", "seo-geo", "seo-verify", "seo-autofix"];
const NEW_SKILLS = ["audithelm-init", ...SEO_SKILLS];
// Skills allowed to queue the paid recheck (seo-autofix only after the user agrees).
const RECHECK_SKILLS = ["seo-verify", "seo-autofix"];

const read = file => fs.readFileSync(file, "utf8");
const skillText = name => read(path.join(SKILLS, name, "SKILL.md"));
const texts = () => NEW_SKILLS.map(name => ({ name, text: skillText(name) }))
    .concat([{ name: "shared/references/seo-rules.md", text: read(RULES_FILE) },
        { name: "shared/references/seo-autofix-classes.md", text: read(CLASSES_FILE) }]);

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

test("only seo-verify and seo-autofix run a recheck", () => {
    for (const name of NEW_SKILLS) {
        const runs = /audithelm_recheck|palsync audithelm recheck/.test(skillText(name));
        const allowed = RECHECK_SKILLS.includes(name);
        assert.equal(runs, allowed, name + (runs ? " must not" : " must") + " run a recheck");
    }
});

test("seo-autofix follows the 6-step flow and the shared AUTO/HUMAN classes", () => {
    const text = skillText("seo-autofix");
    for (const needle of ["../shared/references/seo-autofix-classes.md", "/audithelm-init", "7 days",
        "ask the user once before `audithelm_recheck`", "already_running", "audithelm_triage {all: true}",
        "audithelm_requirements", "audithelm_crawl_pages", "audithelm_page_facts", "audithelm_link_checks",
        "audithelm_dataforseo", "audithelm_striking_distance", "Unsure → HUMAN", "without asking",
        "palsync seo lint", "palsync seo schema", "palsync seo agentic",
        "palsync seo drift --diff --baseline .palsync/seo-baseline.json", "no per-diff approval",
        "status: \"In progress\"", "audithelm_update_finding", "4 rubric fields", "FILE / ISSUE / PROPOSED DIFF / WHY",
        "Do not apply them", "multi-select", ".palsync/seo-reports/YYYY-MM-DD-autofix.md", "deploy in",
        "/seo-verify"]) {
        assert.ok(text.includes(needle), "seo-autofix must cover " + needle);
    }
    // Steps appear in order.
    const order = ["**Site and check.**", "**Gather.**", "**Classify**", "**AUTO.**", "**Lighthouse loop.**",
        "**HUMAN.**", "**Report.**"]
        .map(s => text.indexOf(s));
    assert.ok(order.every((v, i) => v >= 0 && (i === 0 || v > order[i - 1])), "steps in order: " + order);
});

test("seo-autofix loops Lighthouse to >= 95 with a 3-round cap and early stop", () => {
    const text = skillText("seo-autofix");
    const step = text.slice(text.indexOf("**Lighthouse loop.**"), text.indexOf("**HUMAN.**"));
    assert.match(step, /every\s+category\s+on\s+every\s+page\s+>= 95/, "target: every category on every page >= 95");
    for (const needle of ["palsync seo audit", ">= 95", "3 rounds", "no score improved", "lighthouse.lowest", "lighthouse.pages",
        ".palsync/lighthouse/", "skipped", "reason", "never blocks", "HUMAN"]) {
        assert.ok(step.includes(needle), "Lighthouse loop must cover " + needle);
    }
    assert.match(text, /final Lighthouse scores/, "report lists final scores");
    assert.match(text, /audits that still fail/, "report lists remaining failures");
    const classes = read(CLASSES_FILE);
    const auto = classes.slice(classes.indexOf("## AUTO"), classes.indexOf("## HUMAN"));
    assert.match(auto, /Technical Lighthouse fixes/, "AUTO class for technical Lighthouse fixes");
    assert.match(auto, /do not change\s+claims/);
    assert.match(auto, /changes a claim is HUMAN/);
});

test("seo-autofix names the real pal_seo_audit Lighthouse envelope fields", () => {
    const text = skillText("seo-autofix");
    for (const needle of ["envelope.lighthouse.lowest", "envelope.lighthouse.pages", "envelope.diagnostics", "code: \"lighthouse:",
        "{ skipped: true, reason }", "8 per page", ".report.json", "audits"]) {
        assert.ok(text.includes(needle), "seo-autofix must name " + needle);
    }
    // normalizeFinding (src/mcp/envelope.js) maps `rule` to `code`; the envelope has no `rule` key.
    for (const stale of ["lighthouseSummary", "lighthouse.scores", "lighthouse.failed", "lighthouse.skipped", "rule: \"lighthouse:"]) {
        assert.ok(!text.includes(stale), "seo-autofix must not name " + stale);
    }
});

test("seo-autofix-classes defines the AUTO allow-list; unsure or claim-changing is HUMAN", () => {
    const text = read(CLASSES_FILE);
    for (const needle of ["## AUTO", "## HUMAN", "Unsure → HUMAN", "claim", "Title or meta description",
        "Canonical", "H1", "Heading order", "html lang", "Viewport", "alt text", "Broken internal link",
        "Redirect chain", "JSON-LD", "robots.txt", "llms.txt", "sitemap", "noindex", "Mixed content",
        "Pricing", "aggregateRating", "New content", "removal of pages", "cannibalization", "backlinks",
        "unsure"]) {
        assert.ok(text.includes(needle), "seo-autofix-classes.md must include " + needle);
    }
    const rules = read(RULES_FILE);
    const rule1 = rules.slice(rules.indexOf("## Rule 1"), rules.indexOf("## Rule 2"));
    assert.match(rule1, /AUTO class of\s+`seo-autofix-classes\.md`/, "Rule 1 names the AUTO class");
    assert.match(rule1, /without per-diff approval/);
    assert.match(rule1, /Every other\s+change still needs explicit approval/);
    assert.match(skillText("seo-fix"), /\.\.\/shared\/references\/seo-autofix-classes\.md/, "seo-fix links the classes");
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
