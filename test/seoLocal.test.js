"use strict";
// Local SEO checks on a synced site directory (src/core/seoLocal.js): lint, schema, drift and
// agentic. The site scanner reads SOURCE files, so page shells with PalBuilder ${...}
// expressions and <c:fragment> includes must be treated as dynamic (not checked), never as
// missing. Every fixture below is a small site written into a temp workspace; no server, no
// network, no credentials.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { tmpWorkspace } = require("./helpers");
const { runLocalSeo, formatLocalSeo } = require("../src/core/seoLocal");

function inWorkspace(files, fn) {
    const dir = tmpWorkspace(files);
    try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function shell(head, body) {
    return "<!doctype html><html lang='en'><head>" + head + "</head><body>" + body + "</body></html>";
}
function titleTag(text) { return "<title>" + text + "</title>"; }
function descTag(text) { return "<meta name='description' content='" + text + "'>"; }
function canonTag(href) { return "<link rel='canonical' href='" + href + "'>"; }
function h1(text) { return "<h1>" + text + "</h1>"; }

function hasFinding(result, file, rule, severity) {
    return result.findings.some(f => f.file === file && f.rule === rule && (!severity || f.severity === severity));
}

// ---------------------------------------------------------------- lint

const DESC_INDEX = "Acme audits B2B websites for SEO problems and turns every finding into a ranked task list for the team.";
const DESC_MISSING_TITLE = "A landing page with no title element, so the search result has no headline to show for this URL at all.";
const DESC_TWO_TITLES = "A page that carries two title elements, which makes the search engine pick one of them at random each time.";
const DESC_LONG_TITLE = "A page whose title runs past the width that Google shows, so the tail of the title is cut off in results.";
const DESC_DUP_A = "The first of two pages that share one title, which splits the search signal between two separate URLs here.";
const DESC_DUP_B = "The second of two pages that share one title, which splits the search signal between two separate URLs here.";
const DESC_NO_H1 = "A page with body copy but no top level heading, so the outline of the document starts with nothing useful.";
const DESC_TWO_H1 = "A page with two top level headings, so the document outline has two competing entry points for readers.";
const DESC_SKIP = "A page that jumps from the first heading level to the third, which hides a level from screen readers and bots.";
const DESC_IMAGES = "A page with one image that has no alt attribute and one decorative image with an empty alt attribute here.";
const DESC_RELATIVE = "A page whose canonical link is a relative path instead of the full absolute URL that crawlers need to see.";
const DESC_OTHER = "A page whose canonical link points at another domain, which would tell search engines to drop this URL.";
const DESC_LINKS = "A page with one internal link that has no local target and one link that resolves to the about page.";
const DESC_ABOUT = "The about page for the Acme audit team, with the story of how the product and the service started.";
const DESC_FRAGMENT = "A page shell that pulls its top level heading from a named fragment instead of writing it inline.";
const DESC_DYNAMIC = "A page whose head values come from PalBuilder expressions, so the source has nothing static to check.";

const LONG_TITLE = "How we audit every page of a B2B SaaS website with a weekly SEO report";
const DUPLICATE_TITLE = "Audit landing page for growing B2B teams";

function lintWorkspace() {
    return tmpWorkspace({
        "pages/index.html": shell(
            titleTag("Acme SEO audit for B2B sites") + descTag(DESC_INDEX) + canonTag("https://acme.test/"),
            h1("Audit your B2B site")
        ),
        "pages/missing-title.html": shell(
            descTag(DESC_MISSING_TITLE) + canonTag("https://acme.test/missing-title"),
            h1("Untitled page")
        ),
        "pages/two-titles.html": shell(
            titleTag("First title for the twin tag page") + titleTag("Second title for the twin tag page") +
                descTag(DESC_TWO_TITLES) + canonTag("https://acme.test/two-titles"),
            h1("Two titles")
        ),
        "pages/long-title.html": shell(
            titleTag(LONG_TITLE) + descTag(DESC_LONG_TITLE) + canonTag("https://acme.test/long-title"),
            h1("Long title")
        ),
        "pages/missing-description.html": shell(
            titleTag("Page without a meta description") + canonTag("https://acme.test/missing-description"),
            h1("No description")
        ),
        "pages/duplicate-a.html": shell(
            titleTag(DUPLICATE_TITLE) + descTag(DESC_DUP_A) + canonTag("https://acme.test/duplicate-a"),
            h1("Duplicate A")
        ),
        "pages/duplicate-b.html": shell(
            titleTag(DUPLICATE_TITLE) + descTag(DESC_DUP_B) + canonTag("https://acme.test/duplicate-b"),
            h1("Duplicate B")
        ),
        "pages/no-h1.html": shell(
            titleTag("Page with no top level heading") + descTag(DESC_NO_H1) + canonTag("https://acme.test/no-h1"),
            "<p>Body copy with no heading at all.</p>"
        ),
        "pages/two-h1.html": shell(
            titleTag("Page with two top level headings") + descTag(DESC_TWO_H1) + canonTag("https://acme.test/two-h1"),
            h1("First heading") + h1("Second heading")
        ),
        "pages/skip.html": shell(
            titleTag("Page that skips a heading level") + descTag(DESC_SKIP) + canonTag("https://acme.test/skip"),
            h1("Top heading") + "<h3>Skipped level</h3>"
        ),
        "pages/images.html": shell(
            titleTag("Page with image alt text gaps") + descTag(DESC_IMAGES) + canonTag("https://acme.test/images"),
            h1("Images") + "<img src='/shot.png'>" + "<img src='/icon.png' alt=''>"
        ),
        "pages/relative-canonical.html": shell(
            titleTag("Page with a relative canonical") + descTag(DESC_RELATIVE) + canonTag("/pricing"),
            h1("Relative canonical")
        ),
        "pages/other-canonical.html": shell(
            titleTag("Page with a cross domain canonical") + descTag(DESC_OTHER) + canonTag("https://other.test/landing"),
            h1("Other domain")
        ),
        "pages/links.html": shell(
            titleTag("Page with internal links to check") + descTag(DESC_LINKS) + canonTag("https://acme.test/links"),
            h1("Links") + "<a href='missing.html'>Missing target</a>" +
                "<a href='about.html'>About</a>" +
                "<a href='https://acme.test/external'>External</a>" +
                "<a href='mailto:hi@acme.test'>Email</a>"
        ),
        "pages/about.html": shell(
            titleTag("About the Acme audit team") + descTag(DESC_ABOUT) + canonTag("https://acme.test/about"),
            h1("About Acme")
        ),
        "pages/dynamic.html": shell(
            titleTag("${page.title}") + descTag("${page.description}") + canonTag("${page.canonical}"),
            h1("Dynamic page")
        ),
        "pages/fragment-page.html": shell(
            titleTag("Page shell with a hero fragment") + descTag(DESC_FRAGMENT) + canonTag("https://acme.test/fragment"),
            "<c:fragment name='hero'/>"
        ),
        "fragments/hero.html": h1("Hero heading from a fragment")
    });
}

function inLint(fn) {
    const dir = lintWorkspace();
    try { return fn(dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test("lint: title and description presence, count and length", () => inLint(dir => {
    assert.ok(LONG_TITLE.length > 60, "the long-title fixture must exceed 60 characters");
    const result = runLocalSeo("lint", dir);
    assert.equal(result.check, "lint");
    assert.ok(hasFinding(result, "pages/missing-title.html", "titleMissing", "error"));
    assert.ok(hasFinding(result, "pages/two-titles.html", "titleMultiple", "error"));
    assert.ok(hasFinding(result, "pages/long-title.html", "titleLength", "warn"));
    assert.ok(hasFinding(result, "pages/missing-description.html", "descriptionMissing", "error"));
    assert.equal(result.errors, result.findings.filter(f => f.severity === "error").length);
    assert.equal(result.warnings, result.findings.filter(f => f.severity === "warn").length);
}));

test("lint: two pages sharing a title are reported once for both files", () => inLint(dir => {
    const duplicates = runLocalSeo("lint", dir).findings.filter(f => f.rule === "titleDuplicate");
    assert.equal(duplicates.length, 1);
    assert.equal(duplicates[0].severity, "warn");
    assert.ok(duplicates[0].file.includes("pages/duplicate-a.html"));
    assert.ok(duplicates[0].file.includes("pages/duplicate-b.html"));
}));

test("lint: h1 missing, h1 multiple, and a fragment-supplied h1", () => inLint(dir => {
    const result = runLocalSeo("lint", dir);
    assert.ok(hasFinding(result, "pages/no-h1.html", "h1Missing", "error"));
    assert.ok(hasFinding(result, "pages/two-h1.html", "h1Multiple", "warn"));
    assert.ok(!hasFinding(result, "pages/fragment-page.html", "h1Missing"));
}));

test("lint: heading level skips and image alt text", () => inLint(dir => {
    const result = runLocalSeo("lint", dir);
    assert.ok(hasFinding(result, "pages/skip.html", "headingSkip", "warn"));
    const alts = result.findings.filter(f => f.rule === "imgAlt" && f.file === "pages/images.html");
    assert.equal(alts.length, 1);
    assert.ok(alts[0].message.includes("/shot.png"));
    assert.ok(!alts[0].message.includes("/icon.png"), "an empty alt is decoration, not a finding");
}));

test("lint: only internal links with no local target are broken", () => inLint(dir => {
    const result = runLocalSeo("lint", dir);
    const broken = result.findings.filter(f => f.rule === "brokenLink" && f.file === "pages/links.html");
    assert.equal(broken.length, 1);
    assert.ok(broken[0].message.includes("missing.html"));
    assert.ok(!broken[0].message.includes("about.html"), "about.html resolves to pages/about.html");
    assert.ok(!broken[0].message.includes("acme.test/external"), "external links are not local");
    assert.ok(!broken[0].message.includes("mailto"));
}));

test("lint: canonical must be absolute and match the site host", () => inLint(dir => {
    const result = runLocalSeo("lint", dir);
    assert.ok(hasFinding(result, "pages/relative-canonical.html", "canonicalRelative", "error"));
    assert.ok(hasFinding(result, "pages/other-canonical.html", "canonicalDomain", "warn"));
    assert.ok(!hasFinding(result, "pages/index.html", "canonicalDomain"));

    const overridden = runLocalSeo("lint", dir, { domain: "https://other.test" });
    assert.ok(!hasFinding(overridden, "pages/other-canonical.html", "canonicalDomain"));
    assert.ok(hasFinding(overridden, "pages/index.html", "canonicalDomain", "warn"));
}));

test("lint: PalBuilder ${...} expressions are not reported as missing or too long", () => inLint(dir => {
    const result = runLocalSeo("lint", dir);
    assert.deepEqual(result.findings.filter(f => f.file === "pages/dynamic.html"), []);
}));

test("lint: a clean page produces no findings", () => inLint(dir => {
    const result = runLocalSeo("lint", dir);
    assert.deepEqual(result.findings.filter(f => f.file === "pages/index.html"), []);
}));

test("formatLocalSeo: renders a lint result as text", () => inLint(dir => {
    const text = formatLocalSeo(runLocalSeo("lint", dir));
    assert.equal(typeof text, "string");
    assert.ok(text.includes("seo lint"));
    assert.ok(text.includes("titleMissing"));
}));

// ---------------------------------------------------------------- schema

const ORG = {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: "Acme Audit",
    url: "https://acme.test",
    logo: "https://acme.test/logo.png",
    sameAs: ["https://www.linkedin.com/company/acme-audit"]
};

function schemaPage(block) {
    return shell(titleTag("Schema fixture page") +
        "<script type='application/ld+json'>" + block + "</script>" + canonTag("https://acme.test/"),
    h1("Schema fixture"));
}

function inSchema(files) {
    const dir = tmpWorkspace(files);
    try { return runLocalSeo("schema", dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function schemaFor(block) {
    return inSchema({ "pages/index.html": schemaPage(block) });
}

test("schema: a valid Organization block has no findings", () => {
    const result = schemaFor(JSON.stringify(ORG));
    assert.equal(result.check, "schema");
    assert.deepEqual(result.findings, []);
    assert.ok(result.types.includes("Organization"));
});

test("schema: SoftwareApplication needs offers.price and a rating or review", () => {
    const result = schemaFor(JSON.stringify({
        "@context": "https://schema.org",
        "@type": "SoftwareApplication",
        name: "AuditHelm",
        applicationCategory: "BusinessApplication",
        operatingSystem: "Web"
    }));
    const required = result.findings.filter(f => f.rule === "schemaRequired");
    assert.equal(required.length, 2);
    assert.ok(required.every(f => f.severity === "error"));
    const messages = required.map(f => f.message).join(" | ");
    assert.ok(messages.includes("offers.price"));
    assert.ok(messages.includes("aggregateRating"));
});

test("schema: a FAQ Question without acceptedAnswer.text is an error", () => {
    const result = schemaFor(JSON.stringify({
        "@context": "https://schema.org",
        "@type": "FAQPage",
        mainEntity: [{
            "@type": "Question",
            name: "What does the audit check?",
            acceptedAnswer: { "@type": "Answer" }
        }]
    }));
    assert.ok(result.findings.some(f =>
        f.rule === "schemaRequired" && f.severity === "error" && f.message.includes("acceptedAnswer.text")));
});

test("schema: a BreadcrumbList with one item is an error", () => {
    const result = schemaFor(JSON.stringify({
        "@context": "https://schema.org",
        "@type": "BreadcrumbList",
        itemListElement: [{ "@type": "ListItem", position: 1, name: "Home", item: "https://acme.test/" }]
    }));
    const required = result.findings.filter(f => f.rule === "schemaRequired");
    assert.equal(required.length, 1);
    assert.equal(required[0].severity, "error");
    assert.ok(required[0].message.includes("itemListElement"));
});

test("schema: placeholder values are errors that name the field", () => {
    const result = schemaFor(JSON.stringify({
        "@context": "https://schema.org",
        "@type": "Organization",
        name: "TODO",
        url: "https://example.com",
        logo: "https://acme.test/logo.png",
        sameAs: ["https://acme.test/about"]
    }));
    const placeholders = result.findings.filter(f => f.rule === "schemaPlaceholder");
    assert.equal(placeholders.length, 2);
    assert.ok(placeholders.every(f => f.severity === "error"));
    const messages = placeholders.map(f => f.message).join(" | ");
    assert.ok(messages.includes("\"name\""));
    assert.ok(messages.includes("\"url\""));
});

test("schema: an empty string is a warning, not an error", () => {
    const result = schemaFor(JSON.stringify(Object.assign({}, ORG, { sameAs: "" })));
    const empties = result.findings.filter(f => f.rule === "schemaEmpty");
    assert.equal(empties.length, 1);
    assert.equal(empties[0].severity, "warn");
    assert.ok(empties[0].message.includes("sameAs"));
});

test("schema: invalid JSON-LD is a schemaInvalidJson error", () => {
    const result = schemaFor("{\"@context\":\"https://schema.org\",\"@type\":\"Organization\",}");
    const bad = result.findings.filter(f => f.rule === "schemaInvalidJson");
    assert.equal(bad.length, 1);
    assert.equal(bad[0].severity, "error");
});

test("schema: @graph nodes are checked", () => {
    const result = schemaFor(JSON.stringify({
        "@context": "https://schema.org",
        "@graph": [
            ORG,
            { "@type": "SoftwareApplication", name: "AuditHelm" }
        ]
    }));
    assert.ok(result.types.includes("SoftwareApplication"));
    assert.ok(result.findings.some(f =>
        f.rule === "schemaRequired" && f.severity === "error" && f.message.includes("offers.price")));
});

test("schema: a JSON-LD string literal in workflows/web.js is detected", () => {
    const literal = JSON.stringify(ORG);
    const result = inSchema({
        "workflows/web.js": "\"use strict\";\nconst ld = '" + literal + "';\nmodule.exports = { ld };\n"
    });
    assert.ok(result.types.includes("Organization"));
    assert.deepEqual(result.findings, []);
});

// ---------------------------------------------------------------- drift

const DESC_HOME = "The Acme home page for B2B teams that want a weekly SEO audit and a ranked task list.";
const DESC_DRIFT_ABOUT = "The about page for the Acme audit team, with the story of how the product and the service started.";
const DESC_CONTACT = "How to reach the Acme audit team about a trial, a demo, or a question about the audit itself.";

function homePage(title) {
    return shell(titleTag(title) + descTag(DESC_HOME) + canonTag("https://acme.test/") +
        "<script type='application/ld+json'>" + JSON.stringify(ORG) + "</script>",
    h1("Welcome to Acme"));
}

function driftWorkspace() {
    return tmpWorkspace({
        "robots.txt": "User-agent: *\nAllow: /\n",
        "pages/index.html": homePage("Acme home"),
        "pages/about.html": shell(
            titleTag("About Acme") + descTag(DESC_DRIFT_ABOUT) + canonTag("https://acme.test/about"),
            h1("About Acme")
        )
    });
}

test("drift: snapshot then diff reports added, removed, changed titles and robots", () => {
    const dir = driftWorkspace();
    try {
        const baseline = path.join(dir, "seo-baseline.json");
        const snap = runLocalSeo("drift", dir, { mode: "snapshot", baseline });
        assert.equal(snap.check, "drift");
        assert.equal(snap.mode, "snapshot");

        const saved = JSON.parse(fs.readFileSync(baseline, "utf8"));
        const home = saved.routes["/"];
        assert.ok(home, "the snapshot has no / route");
        assert.equal(home.title, "Acme home");
        assert.equal(home.description, DESC_HOME);
        assert.equal(home.canonical, "https://acme.test/");
        assert.deepEqual(home.h1, ["Welcome to Acme"]);
        assert.deepEqual(home.jsonLdTypes, ["Organization"]);
        assert.equal(typeof saved.robotsTxtHash, "string");

        fs.writeFileSync(path.join(dir, "pages/index.html"), homePage("Acme home page"));
        fs.writeFileSync(path.join(dir, "pages/contact.html"), shell(
            titleTag("Contact Acme") + descTag(DESC_CONTACT) + canonTag("https://acme.test/contact"),
            h1("Contact Acme")
        ));
        fs.rmSync(path.join(dir, "pages/about.html"));
        fs.writeFileSync(path.join(dir, "robots.txt"), "User-agent: *\nDisallow: /private\n");

        const diff = runLocalSeo("drift", dir, { baseline });
        assert.deepEqual(diff.added, ["/contact.html"]);
        assert.deepEqual(diff.removed, ["/about.html"]);
        const title = diff.changed.find(c => c.route === "/" && c.field === "title");
        assert.ok(title, "the home title change is not reported");
        assert.equal(title.before, "Acme home");
        assert.equal(title.after, "Acme home page");
        assert.equal(diff.robotsChanged, true);
        assert.equal(diff.drift, 4);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("drift: a diff with no readable baseline is baselineMissing", () => {
    const result = inWorkspace({
        "pages/index.html": homePage("Acme home")
    }, dir => runLocalSeo("drift", dir, { baseline: path.join(dir, "no-baseline.json") }));
    assert.equal(result.errors, 1);
    assert.ok(result.findings.some(f => f.rule === "baselineMissing" && f.severity === "error"));
});

// ---------------------------------------------------------------- agentic

const LLMS_OK = "# Acme audit\n\n> Acme audits B2B websites for SEO problems.\n\n" +
    "## Pages\n\n- [Home](https://acme.test/)\n";

const WORKFLOW_NO_404 = "const route = c.getHref();\n" +
    "switch (route) {\n" +
    "    case \"/\":\n        return \"home\";\n" +
    "    case \"/about\":\n        return \"about\";\n" +
    "    default:\n        return \"home\";\n" +
    "}\n";

const WORKFLOW_404 = "const route = c.getHref();\n" +
    "switch (route) {\n" +
    "    case \"/404\":\n        return \"notFound\";\n" +
    "    default:\n        return \"home\";\n" +
    "}\n";

function agenticFor(files) {
    const dir = tmpWorkspace(files);
    try { return runLocalSeo("agentic", dir); } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

function botAccessMap(result) {
    return Object.fromEntries(result.bots.map(b => [b.bot, b.access]));
}

test("agentic: blocking training bots is fine when the AI search bots are allowed", () => {
    const result = agenticFor({
        "robots.txt": "User-agent: GPTBot\nDisallow: /\n\n" +
            "User-agent: ClaudeBot\nDisallow: /\n\n" +
            "User-agent: OAI-SearchBot\nAllow: /\n\n" +
            "User-agent: Claude-SearchBot\nAllow: /\n\n" +
            "User-agent: PerplexityBot\nAllow: /\n",
        "llms.txt": LLMS_OK
    });
    const access = botAccessMap(result);
    assert.equal(access.GPTBot, "blocked");
    assert.equal(access.ClaudeBot, "blocked");
    assert.equal(access["OAI-SearchBot"], "allowed");
    assert.equal(access["Claude-SearchBot"], "allowed");
    assert.equal(access.PerplexityBot, "allowed");
    assert.deepEqual(result.findings.filter(f => f.rule === "aiSearchBlocked"), []);
});

test("agentic: a site-wide Disallow blocks every AI search bot", () => {
    const result = agenticFor({ "robots.txt": "User-agent: *\nDisallow: /\n", "llms.txt": LLMS_OK });
    const blocked = result.findings.filter(f => f.rule === "aiSearchBlocked");
    assert.equal(blocked.length, 3);
    for (const bot of ["OAI-SearchBot", "Claude-SearchBot", "PerplexityBot"]) {
        assert.ok(blocked.some(f => f.message.includes(bot)), bot + " is not reported as blocked");
    }
});

test("agentic: a specific PerplexityBot group overrides the wildcard block", () => {
    const result = agenticFor({
        "robots.txt": "User-agent: *\nDisallow: /\n\nUser-agent: PerplexityBot\nAllow: /\n",
        "llms.txt": LLMS_OK
    });
    assert.equal(botAccessMap(result).PerplexityBot, "allowed");
    const blocked = result.findings.filter(f => f.rule === "aiSearchBlocked");
    assert.ok(!blocked.some(f => f.message.includes("PerplexityBot")));
    assert.ok(blocked.some(f => f.message.includes("OAI-SearchBot")));
    assert.ok(blocked.some(f => f.message.includes("Claude-SearchBot")));
});

test("agentic: a well formed llms.txt has no llms findings", () => {
    const result = agenticFor({ "robots.txt": "User-agent: *\nAllow: /\n", "llms.txt": LLMS_OK });
    assert.equal(result.llms.present, true);
    assert.deepEqual(result.findings.filter(f => /^llms/.test(f.rule)), []);
});

test("agentic: llms.txt without an H1 is an error", () => {
    const result = agenticFor({
        "robots.txt": "User-agent: *\nAllow: /\n",
        "llms.txt": "> Acme audits B2B websites for SEO problems.\n\n## Pages\n\n- [Home](https://acme.test/)\n"
    });
    const h1Finding = result.findings.find(f => f.rule === "llmsH1");
    assert.ok(h1Finding, "llmsH1 is missing");
    assert.equal(h1Finding.severity, "error");
});

test("agentic: no llms.txt is reported as missing", () => {
    const result = agenticFor({ "robots.txt": "User-agent: *\nAllow: /\n" });
    assert.ok(result.findings.some(f => f.rule === "llmsMissing"));
});

test("agentic: a catch-all workflow switch with no 404 is a soft 404 risk", () => {
    const risk = agenticFor({
        "robots.txt": "User-agent: *\nAllow: /\n",
        "llms.txt": LLMS_OK,
        "workflows/web.js": WORKFLOW_NO_404
    });
    assert.ok(risk.findings.some(f => f.rule === "soft404Risk" && f.severity === "warn"));

    const handled = agenticFor({
        "robots.txt": "User-agent: *\nAllow: /\n",
        "llms.txt": LLMS_OK,
        "workflows/web.js": WORKFLOW_404
    });
    assert.deepEqual(handled.findings.filter(f => f.rule === "soft404Risk"), []);
});

test("agentic: robots.txt served as a workflow string is found", () => {
    const result = agenticFor({
        "workflows/web.js": "\"use strict\";\n" +
            "const robots = \"User-agent: *\\nDisallow: /\\n\";\n" +
            "if (c.getHref() === \"/robots.txt\") return text(robots, 200, \"text/plain\");\n"
    });
    assert.ok(result.robots, "no robots.txt source was found");
    assert.ok(result.robots.source.includes("workflows/web.js"));
    assert.equal(botAccessMap(result)["OAI-SearchBot"], "blocked");
    assert.ok(result.findings.some(f => f.rule === "aiSearchBlocked"));
});
