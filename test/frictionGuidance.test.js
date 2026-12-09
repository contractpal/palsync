"use strict";

// Regression contracts distilled from the company_directory improvement report and the
// equipment_checkout friction report. These tests intentionally check durable guidance and
// examples rather than prose layout, so the skills can still be edited and reorganized.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const BUNDLED = path.join(ROOT, "bundled-context");

function read(rel) {
    return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

function mustMatch(text, pattern, message) {
    assert.match(text, pattern, message);
}

test("console workflow guidance distinguishes reserved globals from handler locals", () => {
    const consoleGuide = read("bundled-context/skills/palbuilder-workflow/references/console.md");
    const workflow = read("bundled-context/skills/palbuilder-workflow/SKILL.md");
    const es3 = read("bundled-context/skills/palbuilder-core/references/es3-cheatsheet.md");

    mustMatch(consoleGuide, /var[^;\n]*\bpal\b[^;]*;/, "canonical console skeleton must declare pal");
    mustMatch(consoleGuide, /pal\s*=\s*c\.getPal\(\)\s*;/, "canonical console skeleton must assign pal");
    for (const [label, text] of [["console guide", consoleGuide], ["workflow skill", workflow], ["ES3 cheatsheet", es3]]) {
        mustMatch(text, /(?:locals?|local variables?|function[- ]scope|inside (?:that|the|a) (?:handler|function))/i,
            label + " must explain function-local variables");
    }
    mustMatch(es3, /(?:global\s+vs\.?\s+local|reserved globals?[^\n]*local)/i,
        "ES3 cheatsheet must explicitly contrast global and local declarations");
    mustMatch(es3, /empty\s*\([^)]*\)[^\n]*(?:EL|template)|(?:EL|template)[^\n]*empty\s*\(/i,
        "ES3 cheatsheet must say empty() belongs to EL, not workflow JS");
    mustMatch(es3, /\.trim\(\)[\s\S]{0,140}(?:unavailable|not available|unsupported|do not use)|(?:unavailable|not available|unsupported|do not use)[\s\S]{0,140}\.trim\(\)/i,
        "ES3 cheatsheet must call out unavailable String.prototype.trim");
    mustMatch(es3, /\.includes\([^)]*\)[^\n]*indexOf|indexOf[^\n]*\.includes\([^)]*\)/i,
        "ES3 cheatsheet must give indexOf as the includes replacement");
});

test("dataset write examples preserve the asymmetric update/delete signatures", () => {
    const datasets = read("bundled-context/skills/palbuilder-data/references/datasets.md");
    const dataSkill = read("bundled-context/skills/palbuilder-data/SKILL.md");

    mustMatch(datasets, /deleteRecord(?:\s*\([^)]*(?:id|Id)[^)]*\))?[\s\S]{0,100}(?:not|NOT)[^\n]*(?:record object|record)|(?:not|NOT)[^\n]*(?:record object|record)[\s\S]{0,100}deleteRecord(?:\s*\([^)]*(?:id|Id))?/i,
        "deleteRecord guidance must say it takes the primary-key id, not a record");
    mustMatch(datasets, /updateRecord\s*\(\s*record\s*\)/,
        "the contrast must retain updateRecord(record)");
    mustMatch(dataSkill, /c\.getDateUtil\(\)\.createDate\(\)|var\s+dateUtil\s*;[\s\S]{0,500}dateUtil\s*=\s*c\.getDateUtil\(\)/,
        "date examples must obtain dateUtil instead of implying a magic global");
});

test("pal_exercise guidance uses precise row scope and teaches the full CRUD flow", () => {
    const loop = read("bundled-context/skills/pal-loop/SKILL.md");
    const exercise = read("bundled-context/skills/shared/references/exercise-authoring.md");

    // Exercise authoring moved to shared reference in pal-loop trim — body now carries mandatory read; verify detail in the reference.
    mustMatch(exercise, /tr:has\(\[data-label=["']Name["']\]:has-text\(/,
        "row-action example must scope through the identifying data-label cell");
    mustMatch(exercise, /(?:first load|initial (?:screen|view)|opens? on[^\n]*list|loads? the list)[\s\S]{0,180}(?:Add|Create)|(?:Add|Create)[\s\S]{0,180}(?:before[^\n]*fill|navigate[^\n]*form)/i,
        "console create exercise must navigate from the initial list to the form");
    mustMatch(exercise, /After an EDIT[\s\S]{0,260}new value[\s\S]{0,160}absence/i,
        "edit verification must require the new value and reject the old value");
    mustMatch(exercise, /After a DELETE[\s\S]{0,180}absent/i,
        "delete verification must assert the deleted value is absent");
    const verify = read("bundled-context/skills/pal-loop/references/verify-mechanics.md");
    mustMatch(loop, /references\/verify-mechanics\.md/i,
        "pal-loop must load verification mechanics at the Verify transition");
    mustMatch(verify, /exercise-authoring\.md/i,
        "verification mechanics must route agents to exercise authoring");
});

test("pal authoring guidance routes fragment and JEXL details to frontend", () => {
    const contract = read("bundled-context/CLAUDE.md");
    const markup = read("bundled-context/rules/markup.md");
    const frontend = read("bundled-context/skills/palbuilder-frontend/SKILL.md");

    mustMatch(contract, /Markup\/browser UI → `palbuilder-frontend`/,
        "the injected contract must route markup work to the frontend skill");
    mustMatch(markup, /Use only documented `c:` attributes[^\n]*`palbuilder-frontend`/,
        "the injected markup rule must direct unfamiliar tags to the owning skill");
    mustMatch(frontend, /Apache Commons JEXL[^\n]*platform extensions/i,
        "frontend guidance must identify the actual expression engine");
    mustMatch(frontend, /data\.set\(["']first-name["'][\s\S]{0,240}\$\{info\.get\(["']first-name["']\)\}/i,
        "frontend guidance must show the required accessor for non-JEXL-friendly keys");
});

test("frontend skill retains the core PalBuilder operating contract", () => {
    const frontend = read("bundled-context/skills/palbuilder-frontend/SKILL.md");

    mustMatch(frontend, /PalBuilder frontend is XHTML \+ platform `c:` tags \+ EL bindings/i,
        "frontend skill must identify the platform markup contract");
    mustMatch(frontend, /c:a[\s\S]{0,160}server action[\s\S]{0,160}action=/i,
        "frontend skill must retain c:a server-action semantics");
    for (const pattern of [/ordinary[\s\S]{0,30}<form>/i, /href="\?action=/i, /fetch/i, /ClientPal/i]) {
        mustMatch(frontend, pattern, "fragment submission must reject generic transport replacements");
    }
    mustMatch(frontend, /c:fragment[\s\S]{0,160}registered[\s\S]{0,160}fragment/i,
        "frontend skill must retain registered fragment insertion");
    mustMatch(frontend, /c:list[\s\S]{0,160}server-provided[\s\S]{0,160}DataList/i,
        "frontend skill must retain server list rendering");
    mustMatch(frontend, /c:if[\s\S]{0,100}c:choose[\s\S]{0,160}conditional/i,
        "frontend skill must retain conditional platform tags");
    mustMatch(frontend, /c:field[\s\S]{0,160}PalBuilder-bound/i,
        "frontend skill must retain bound-field guidance");
    mustMatch(frontend, /Fragments cannot contain a `<script>`/i,
        "frontend skill must forbid fragment scripts");
    for (const pattern of [/\$\{row\.field\}/, /\.get\('name'\)/, /eq[\s\S]{0,20}ne/, /empty\(x\)/, /formatter/]) {
        mustMatch(frontend, pattern, "frontend skill must retain the essential EL/JEXL dialect");
    }
});

test("pal-level manifest guidance no longer dead-ends on data and datalists", () => {
    const manifest = read("bundled-context/skills/palbuilder-core/references/pal-json.md");
    const payloads = read("bundled-context/skills/palbuilder-data/references/payloads.md");
    const contract = read("bundled-context/CLAUDE.md") + "\n" + read("src/launcher/contextInject.js");

    mustMatch(manifest, /^##+\s+`?data`?\b/im, "pal.json reference must document the data section");
    mustMatch(manifest, /"fields"\s*:\s*\{\s*"DatasetField"\s*:\s*\[[\s\S]{0,500}"fieldName"\s*:\s*"equipmentId"[\s\S]{0,100}"fieldType"\s*:\s*"Primary key"/,
        "pal.json reference must show the serialized fields.DatasetField shape");
    mustMatch(manifest, /fieldName[\s\S]{0,100}fieldType[\s\S]{0,160}(?:not|NOT)[^\n]*name[^\n]*type/,
        "pal.json reference must reject name/type aliases for dataset fields");
    mustMatch(manifest, /bare `?fields:\s*\[\]`?[\s\S]{0,80}(?:wrong|invalid)/i,
        "pal.json reference must warn against a bare fields array");
    mustMatch(manifest, /"Fragment"[\s\S]{0,260}"palType"\s*:\s*"palTypeConsole"[\s\S]{0,100}"parseable"\s*:\s*false/,
        "pal.json reference must show the typed console Fragment manifest shape");
    const loop = read("bundled-context/skills/pal-loop/SKILL.md");
    mustMatch(loop, /Before creating the first[\s\S]{0,280}pal-json\.md[\s\S]{0,280}typed manifest wrapper/i,
        "pal-loop must load the owning manifest reference immediately before creation");
    mustMatch(manifest, /^##+\s+`?datalists`?\b/im, "pal.json reference must document the datalists section");
    mustMatch(manifest, /pal\.getData\s*\(/, "data section must connect manifest shape to runtime read API");
    mustMatch(manifest, /pal\.getDataList\s*\(/, "datalists section must connect manifest shape to runtime read API");
    mustMatch(payloads, /(?:data|`data`)[\s\S]{0,80}(?:datalists|`datalists`)[\s\S]{0,120}pal-json\.md|pal-json\.md[\s\S]{0,120}(?:data|`data`)[\s\S]{0,80}(?:datalists|`datalists`)/i,
        "payload guidance must point to the specific data/datalists manifest sections");
    mustMatch(payloads, /ConsolePacket[\s\S]{0,180}(?:not pal configuration|shared mutable state|not[^\n]*persistent)/i,
        "payload guidance must prevent using ConsolePacket as pal-level static configuration");
    mustMatch(manifest, /DesktopBinding[\s\S]{0,420}name[^\n]*(?:tile label|field)[\s\S]{0,180}icon/i,
        "desktopBindings guidance must identify the name and icon fields");
    mustMatch(manifest, /desktopBindings[\s\S]{0,300}(?:omit|skip)[^\n]*(?:unless|if)[^\n]*(?:spec|tile)/i,
        "desktopBindings guidance must keep the optional tile out of unrelated pals");
    mustMatch(contract, /createDataViewBuilder\(\)/,
        "injected guidance must distinguish runtime DataViewBuilder from manifest provisioning");
    mustMatch(contract, /createDataViewBuilder\(\)[^\n]*(?:runtime|workflow)|(?:runtime|workflow)[^\n]*createDataViewBuilder\(\)/i,
        "runtime DataView creation must be stated explicitly");
});

test("platform chrome and screenshot auth failures are classified as tool evidence", () => {
    const loop = read("bundled-context/skills/pal-loop/SKILL.md");
    const review = read("bundled-context/skills/pal-review/SKILL.md");
    const renderRule = read("bundled-context/skills/pal-review/references/console-render-verification.md");

    mustMatch(review, /platform(?:-| )chrome|platform-injected/i,
        "pal-review must distinguish platform chrome from pal-owned DOM");
    mustMatch(loop, /references\/verify-mechanics\.md/i,
        "pal-loop must load the screenshot verification owner");
    mustMatch(read("bundled-context/skills/pal-loop/references/verify-mechanics.md"), /console-chrome-exception\.md/i,
        "verification owner must route platform-chrome handling to its owner");
    mustMatch(renderRule, /(?:login|auth)[^\n]*(?:redirect|expired|wrong page)|(?:redirect|wrong page)[^\n]*(?:login|auth)/i,
        "render verification must classify login/auth redirects as failed evidence");
    // Not the URL: c:a navigation leaves window.location stale (palbuilder-frontend
    // references/platform-facts.md), so rendered text is the console state oracle.
    mustMatch(renderRule, /stateVerified/,
        "render verification must require checking that the captured screen is the requested one");
    mustMatch(renderRule, /expect:\[/,
        "render verification must tell the agent to declare the expected visible strings");
});

test("ServiceRequest guidance preserves the verified secure submit contract", () => {
    const http = read("bundled-context/skills/palbuilder-data/references/http-client.md");
    const skill = read("bundled-context/skills/palbuilder-data/SKILL.md");

    mustMatch(http, /submit\(url, failOnSSLHandshake, allowRedirect\)/,
        "HTTP reference must name the documented positional submit signature");
    for (const text of [http, skill]) {
        mustMatch(text, /submit\(url, true, false\)/,
            "HTTP examples must retain certificate validation and disable redirects by default");
        assert.doesNotMatch(text, /submit\(url, false, true\)|followRedirects|\?\?\?|third argument is undocumented/i,
            "HTTP guidance must not revive the insecure undocumented-argument pattern");
    }
    for (const pattern of [/setIgnoreStatusCodes\(true\)/, /connect[^\n]*30[\s\S]{0,80}data[^\n]*300/i,
        /getResponseLength\(\)/, /getResponseHeader/, /getResponseTime\(\)/, /isSuccess\(\)/,
        /isError\(\)/, /readJSON\(\)/, /utf-8[\s\S]{0,100}iso-8859-1[\s\S]{0,100}utf-16[\s\S]{0,100}windows-1252/]) {
        mustMatch(http, pattern, "HTTP reference must retain the verified response surface");
    }
    mustMatch(http, /maximum upload allowance[\s\S]{0,160}getResponseLength\(\)/,
        "HTTP reference must explain bounded readBody behavior and its companion check");
});

test("browser JS skill enforces readable ES modules and stays out of workflow JS", () => {
    const skill = read("bundled-context/skills/palbuilder-browser-js/SKILL.md");
    const contract = read("bundled-context/CLAUDE.md");
    const frontend = read("bundled-context/skills/palbuilder-frontend/SKILL.md");
    const frontmatter = skill.match(/^---\n([\s\S]*?)\n---/)[1];

    mustMatch(frontmatter, /^name: palbuilder-browser-js$/m, "skill name must match its directory");
    mustMatch(frontmatter, /description:.*scripts\/\*\.js.*Not for workflow JS/,
        "description must scope the skill to browser scripts and exclude workflow JS");
    mustMatch(contract, /Browser scripts[^\n]*→ `palbuilder-browser-js`/, "routing must name the skill");
    mustMatch(frontend, /`palbuilder-browser-js`/, "frontend skill must point to browser JS skill");
    mustMatch(skill, /es3-cheatsheet\.md/, "must point workflow JS to the restricted-engine reference");
    mustMatch(skill, /type="module"/, "must require ES module script tags");
    mustMatch(skill, /No IIFEs/, "must forbid IIFEs");
    mustMatch(skill, /^export const \w+ = \{[^}]+\};$/m, "must show an explicit export object");
    mustMatch(skill, /never a fragment/, "must keep scripts out of fragments");

    // The readiness event is case-sensitive: the dispatcher and the workflow listener must agree.
    const dispatched = skill.match(/new CustomEvent\("(\w+)"\)/)[1];
    const listened = skill.match(/addEventListener\('(\w+)'/)[1];
    assert.strictEqual(listened, dispatched, "runJS listener must use the dispatched event name");
    assert.strictEqual(dispatched, "appReady");
});
