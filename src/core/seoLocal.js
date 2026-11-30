"use strict";
// Local, deterministic SEO checks on a synced site directory (no server, no login):
//   lint    - head tags, headings, image alt, canonicals, relative internal links
//   schema  - JSON-LD syntax and B2B SaaS type fields (Organization, SoftwareApplication, FAQPage, BreadcrumbList)
//   drift   - snapshot of the SEO surface and a diff against it
//   agentic - robots.txt AI crawler rules, llms.txt structure, 404 / catch-all routing
// pal_seo_audit checks the RENDERED last-pushed page; these check the SOURCE. PalBuilder page
// shells fill heads from `${...}` expressions and `<c:fragment>` includes, so a dynamic value is
// reported as dynamic (not checked), never as missing.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { collectMetas } = require("./seoAudit");

const SKIP_DIRS = new Set(["node_modules", "archives", "reports", "plans", "bench", "eval"]);
const MAX_FILES = 5000;
const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_INCLUDE_DEPTH = 6;
const DEFAULT_BASELINE = path.join(".palsync", "seo-baseline.json");

const AI_SEARCH_BOTS = ["OAI-SearchBot", "Claude-SearchBot", "PerplexityBot"];
const AI_TRAINING_BOTS = ["GPTBot", "ClaudeBot"];

// ---------------------------------------------------------------- site scan

function walk(root) {
    const out = [];
    const stack = [""];
    while (stack.length && out.length < MAX_FILES) {
        const rel = stack.pop();
        let entries;
        try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch (e) { continue; }
        for (const ent of entries) {
            const childRel = rel ? rel + "/" + ent.name : ent.name;
            if (ent.isDirectory()) {
                if (!ent.name.startsWith(".") && !SKIP_DIRS.has(ent.name)) stack.push(childRel);
            } else if (ent.isFile()) out.push(childRel);
        }
    }
    return out.sort();
}

function readText(abs) {
    try {
        if (fs.statSync(abs).size > MAX_FILE_BYTES) return null;
        return fs.readFileSync(abs, "utf8");
    } catch (e) { return null; }
}

const isDynamic = value => typeof value === "string" && /\$\{/.test(value);
const stripComments = html => html.replace(/<!--[\s\S]*?-->/g, "");
const isDocument = html => /<html[\s>]/i.test(html) || /<head[\s>]/i.test(html);

function scanSite(dir) {
    const root = path.resolve(dir);
    const rels = walk(root);
    const files = [];
    const fragments = new Map();
    for (const rel of rels) {
        if (!/\.html?$/i.test(rel)) continue;
        const text = readText(path.join(root, rel));
        if (text == null) continue;
        const html = stripComments(text);
        const file = { rel, html, document: isDocument(html) };
        files.push(file);
        if (!file.document) {
            const name = path.basename(rel).replace(/\.html?$/i, "");
            if (!fragments.has(name)) fragments.set(name, file);
        }
    }
    const scripts = [];
    for (const rel of rels) {
        if (!/\.js$/i.test(rel) || !/(^|\/)workflows\//.test(rel)) continue;
        const text = readText(path.join(root, rel));
        if (text != null) scripts.push({ rel, text });
    }
    // Shallowest first, so a site-root robots.txt wins over a nested fixture copy.
    const depth = rel => rel.split("/").length;
    const named = name => rels.filter(rel => path.basename(rel).toLowerCase() === name)
        .sort((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1));
    return { root, rels, files, fragments, scripts, named };
}

// A page shell plus its statically named <c:fragment> includes, inlined recursively.
function assemble(file, site) {
    let dynamicIncludes = false;
    const seen = new Set([file.rel]);
    function expand(html, depth) {
        return html.replace(/<c:fragment\b[^>]*\bname=["']([^"']*)["'][^>]*\/?>/gi, (tag, name) => {
            if (isDynamic(name)) { dynamicIncludes = true; return ""; }
            const frag = site.fragments.get(name);
            if (!frag || seen.has(frag.rel) || depth >= MAX_INCLUDE_DEPTH) return "";
            seen.add(frag.rel);
            return expand(frag.html, depth + 1);
        });
    }
    return { html: expand(file.html, 0), dynamicIncludes };
}

function routeFor(rel) {
    let r = rel.replace(/^pages\//, "");
    if (/(^|\/)index\.html?$/i.test(r)) r = r.replace(/index\.html?$/i, "");
    return "/" + r;
}

function attr(tag, name) {
    const m = tag.match(new RegExp("\\b" + name + "\\s*=\\s*(\"([^\"]*)\"|'([^']*)')", "i"));
    return m ? (m[2] !== undefined ? m[2] : m[3]) : null;
}

const textOf = html => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

function extractHead(html) {
    const titles = [];
    const titleRe = /<title\b[^>]*>([\s\S]*?)<\/title>/gi;
    let m;
    while ((m = titleRe.exec(html))) titles.push(m[1].trim());
    const descriptions = collectMetas(html).filter(x => x.key === "description").map(x => x.content == null ? "" : x.content.trim());
    const canonicals = (html.match(/<link\b[^>]*>/gi) || [])
        .filter(tag => /^canonical$/i.test((attr(tag, "rel") || "").trim()))
        .map(tag => attr(tag, "href") || "");
    const h1s = [];
    const h1Re = /<h1\b[^>]*>([\s\S]*?)<\/h1>/gi;
    while ((m = h1Re.exec(html))) h1s.push(textOf(m[1]));
    return { titles, descriptions, canonicals, h1s };
}

function jsonLdBlocks(html) {
    const blocks = [];
    const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html))) {
        if (/application\/ld\+json/i.test(attr("<x " + m[1] + ">", "type") || "")) blocks.push({ text: m[2].trim() });
    }
    // PalBuilder's <c:script ... type="application/ld+json" body="${...}"/>: always dynamic.
    for (const tag of html.match(/<c:script\b[^>]*>/gi) || []) {
        if (/application\/ld\+json/i.test(attr(tag, "type") || "")) blocks.push({ text: attr(tag, "body") || "", tag: true });
    }
    return blocks;
}

function finding(list, severity, rule, file, message) {
    list.push({ severity, rule, file, message });
}

function tally(findings) {
    return {
        errors: findings.filter(f => f.severity === "error").length,
        warnings: findings.filter(f => f.severity === "warn").length
    };
}

// ---------------------------------------------------------------- lint

function hostOf(url) {
    try { return new URL(url).host.toLowerCase(); } catch (e) { return null; }
}

function linkResolves(href, file, site) {
    const clean = href.split("#")[0].split("?")[0];
    if (!clean) return true;
    let decoded = clean;
    try { decoded = decodeURIComponent(clean); } catch (e) { /* keep raw */ }
    const base = decoded.startsWith("/") ? decoded.slice(1) : path.posix.join(path.posix.dirname(file.rel), decoded);
    const target = path.posix.normalize(base).replace(/\/$/, "");
    const name = path.posix.basename(target).replace(/\.html?$/i, "");
    const candidates = [target, target + ".html", target + "/index.html", "pages/" + path.posix.basename(target),
        "pages/" + name + ".html"];
    if (candidates.some(c => site.rels.includes(c))) return true;
    if (target === "" || target === ".") return true;
    // A PalBuilder route can be a fragment chosen by the workflow, or a name the workflow switches on.
    if (site.fragments.has(name)) return true;
    const quoted = new RegExp("[\"']" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(\\.html)?[\"']");
    return site.scripts.some(s => quoted.test(s.text));
}

function headingJumps(html) {
    const jumps = [];
    let prev = 0;
    const re = /<h([1-6])\b/gi;
    let m;
    while ((m = re.exec(html))) {
        const level = Number(m[1]);
        if (prev && level > prev + 1) jumps.push("h" + prev + " -> h" + level);
        prev = level;
    }
    return jumps;
}

function lintSite(dir, { domain } = {}) {
    const site = scanSite(dir);
    const findings = [];
    const pages = [];
    let dynamicValues = 0;
    for (const file of site.files.filter(f => f.document)) {
        const assembled = assemble(file, site);
        pages.push({ file, assembled, head: extractHead(assembled.html) });
    }

    const canonicalHosts = {};
    for (const p of pages) for (const c of p.head.canonicals) {
        const h = !isDynamic(c) && hostOf(c);
        if (h) canonicalHosts[h] = (canonicalHosts[h] || 0) + 1;
    }
    const expectedHost = domain ? (hostOf(domain) || String(domain).toLowerCase())
        : Object.keys(canonicalHosts).sort((a, b) => canonicalHosts[b] - canonicalHosts[a])[0] || null;

    const seenTitles = {};
    const seenDescriptions = {};
    for (const { file, assembled, head } of pages) {
        const f = file.rel;
        // title
        if (head.titles.length === 0) finding(findings, "error", "titleMissing", f, "No <title>. Add <title>Primary keyword - Brand</title> in <head>.");
        else if (head.titles.length > 1) finding(findings, "error", "titleMultiple", f, head.titles.length + " <title> elements. Keep exactly one.");
        for (const t of head.titles.slice(0, 1)) {
            if (isDynamic(t)) { dynamicValues++; continue; }
            if (!t) finding(findings, "error", "titleMissing", f, "The <title> is empty.");
            else if (t.length > 60) finding(findings, "warn", "titleLength", f, "The <title> is " + t.length + " characters; keep it at most 60.");
            else if (t.length < 15) finding(findings, "warn", "titleLength", f, "The <title> is " + t.length + " characters; write 15-60.");
            if (t) (seenTitles[t] = seenTitles[t] || []).push(f);
        }
        // meta description
        if (head.descriptions.length === 0) finding(findings, "error", "descriptionMissing", f, "No <meta name=\"description\">. Add one of 50-160 characters.");
        else if (head.descriptions.length > 1) finding(findings, "error", "descriptionMultiple", f, head.descriptions.length + " meta descriptions. Keep exactly one.");
        for (const d of head.descriptions.slice(0, 1)) {
            if (isDynamic(d)) { dynamicValues++; continue; }
            if (!d) finding(findings, "error", "descriptionMissing", f, "The meta description is empty.");
            else if (d.length > 160) finding(findings, "warn", "descriptionLength", f, "The meta description is " + d.length + " characters; keep it at most 160.");
            else if (d.length < 50) finding(findings, "warn", "descriptionLength", f, "The meta description is " + d.length + " characters; write 50-160.");
            if (d) (seenDescriptions[d] = seenDescriptions[d] || []).push(f);
        }
        // h1 (page shell plus static fragment includes)
        if (head.h1s.length === 0) {
            if (assembled.dynamicIncludes) dynamicValues++;
            else finding(findings, "error", "h1Missing", f, "No <h1> in the page or its included fragments. Add exactly one.");
        } else if (head.h1s.length > 1) {
            finding(findings, "warn", "h1Multiple", f, head.h1s.length + " <h1> elements (page plus static fragments). Keep one; demote the others to <h2>.");
        }
        // canonical
        const canon = head.canonicals;
        if (canon.length === 0) finding(findings, "warn", "canonicalMissing", f, "No <link rel=\"canonical\">. Add one with the absolute page URL.");
        else if (canon.length > 1) finding(findings, "warn", "canonicalMultiple", f, canon.length + " canonical links. Keep exactly one.");
        if (canon.length) {
            const c = canon[0];
            if (isDynamic(c)) dynamicValues++;
            else if (!/^https?:\/\//i.test(c)) finding(findings, "error", "canonicalRelative", f, "The canonical \"" + c + "\" is not absolute. Use the full https:// URL.");
            else if (expectedHost && hostOf(c) !== expectedHost) {
                finding(findings, "warn", "canonicalDomain", f, "The canonical host " + hostOf(c) + " differs from the site host " + expectedHost + ".");
            }
        }
    }
    for (const [t, list] of Object.entries(seenTitles)) if (list.length > 1) {
        finding(findings, "warn", "titleDuplicate", list.join(", "), "The same <title> \"" + t.slice(0, 60) + "\" is on " + list.length + " pages. Make each title unique.");
    }
    for (const [d, list] of Object.entries(seenDescriptions)) if (list.length > 1) {
        finding(findings, "warn", "descriptionDuplicate", list.join(", "), "The same meta description is on " + list.length + " pages. Make each one unique.");
    }

    // Per-file checks run on every HTML file (pages and fragments).
    for (const file of site.files) {
        const jumps = headingJumps(file.html);
        if (jumps.length) finding(findings, "warn", "headingSkip", file.rel, "Heading level skipped (" + Array.from(new Set(jumps)).join(", ") + "). Use the next level down.");
        const noAlt = (file.html.match(/<img\b[^>]*>/gi) || []).filter(tag => attr(tag, "alt") === null);
        if (noAlt.length) {
            const srcs = noAlt.slice(0, 3).map(tag => attr(tag, "src") || "(no src)");
            finding(findings, "warn", "imgAlt", file.rel, noAlt.length + " <img> without alt (" + srcs.join(", ") + "). Add alt text, or alt=\"\" for decoration.");
        }
        const broken = [];
        for (const tag of file.html.match(/<a\b[^>]*>/gi) || []) {
            const href = attr(tag, "href");
            if (!href || isDynamic(href) || /^(#|[a-z][a-z0-9+.-]*:|\/\/)/i.test(href.trim())) continue;
            if (!linkResolves(href.trim(), file, site)) broken.push(href.trim());
        }
        if (broken.length) {
            finding(findings, "warn", "brokenLink", file.rel, broken.length + " internal link(s) with no local target: " + Array.from(new Set(broken)).slice(0, 5).join(", ") + ".");
        }
    }

    return Object.assign({ check: "lint", root: site.root, pages: pages.length, files: site.files.length,
        siteHost: expectedHost, dynamicValues }, tally(findings), { findings });
}

// ---------------------------------------------------------------- schema
// Field rules: Google Search Central structured-data docs (checked 2026-11):
// https://developers.google.com/search/docs/appearance/structured-data/software-app (name,
// offers.price, aggregateRating or review required), .../breadcrumb (itemListElement, at least two
// ListItems with position, name, item), .../organization (no required fields; name, url, logo,
// sameAs recommended). FAQPage follows schema.org (mainEntity Question + acceptedAnswer.text).

const TYPE_GROUPS = {
    Organization: ["Organization", "Corporation", "OnlineBusiness"],
    SoftwareApplication: ["SoftwareApplication", "WebApplication", "MobileApplication"],
    FAQPage: ["FAQPage"],
    BreadcrumbList: ["BreadcrumbList"]
};

const PLACEHOLDER = /^(todo|tbd|xxx+|placeholder|lorem ipsum.*|your[ -][a-z -]+|company name|n\/a|null|undefined|\{\{.*\}\}|\[[^\]]*\])$|lorem ipsum|example\.(com|org)|YOUR-DOMAIN|\bTODO\b/i;

function typesOf(node) {
    const t = node && node["@type"];
    return Array.isArray(t) ? t.map(String) : t ? [String(t)] : [];
}

function groupOf(node) {
    const types = typesOf(node);
    return Object.keys(TYPE_GROUPS).find(g => TYPE_GROUPS[g].some(t => types.includes(t))) || null;
}

function nodesOf(json) {
    const out = [];
    const visit = v => {
        if (Array.isArray(v)) v.forEach(visit);
        else if (v && typeof v === "object") {
            if (Array.isArray(v["@graph"])) v["@graph"].forEach(visit);
            if (v["@type"]) out.push(v);
        }
    };
    visit(json);
    return out;
}

const present = v => v !== undefined && v !== null && !(typeof v === "string" && v.trim() === "") && !(Array.isArray(v) && v.length === 0);

function placeholderPaths(value, prefix, out) {
    if (typeof value === "string") {
        if (isDynamic(value)) return out;
        if (value.trim() === "") out.push({ path: prefix, kind: "empty" });
        else if (PLACEHOLDER.test(value.trim())) out.push({ path: prefix, kind: "placeholder", value: value.slice(0, 60) });
    } else if (Array.isArray(value)) value.forEach((v, i) => placeholderPaths(v, prefix + "[" + i + "]", out));
    else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) placeholderPaths(v, prefix ? prefix + "." + k : k, out);
    return out;
}

function checkNode(node, file, findings) {
    const group = groupOf(node);
    const label = typesOf(node).join("/");
    const need = (cond, severity, rule, message) => { if (!cond) finding(findings, severity, rule, file, label + ": " + message); };
    if (group === "Organization") {
        for (const k of ["name", "url", "logo", "sameAs"]) need(present(node[k]), "warn", "schemaRecommended", "add recommended \"" + k + "\".");
    } else if (group === "SoftwareApplication") {
        need(present(node.name), "error", "schemaRequired", "\"name\" is required.");
        const offers = Array.isArray(node.offers) ? node.offers : node.offers ? [node.offers] : [];
        need(offers.some(o => o && present(o.price)), "error", "schemaRequired", "\"offers.price\" is required (use 0 for free).");
        need(present(node.aggregateRating) || present(node.review), "error", "schemaRequired", "\"aggregateRating\" or \"review\" is required for the rich result.");
        for (const k of ["applicationCategory", "operatingSystem"]) need(present(node[k]), "warn", "schemaRecommended", "add recommended \"" + k + "\".");
        if (offers.some(o => o && Number(o.price) > 0 && !present(o.priceCurrency))) {
            finding(findings, "warn", "schemaRecommended", file, label + ": add \"offers.priceCurrency\" for a non-zero price.");
        }
    } else if (group === "FAQPage") {
        const items = Array.isArray(node.mainEntity) ? node.mainEntity : node.mainEntity ? [node.mainEntity] : [];
        need(items.length > 0, "error", "schemaRequired", "\"mainEntity\" must list Question items.");
        items.forEach((q, i) => {
            need(q && typesOf(q).includes("Question") && present(q.name), "error", "schemaRequired", "mainEntity[" + i + "] needs @type Question and \"name\".");
            need(q && q.acceptedAnswer && present(q.acceptedAnswer.text), "error", "schemaRequired", "mainEntity[" + i + "] needs \"acceptedAnswer.text\".");
        });
    } else if (group === "BreadcrumbList") {
        const items = Array.isArray(node.itemListElement) ? node.itemListElement : [];
        need(items.length >= 2, "error", "schemaRequired", "\"itemListElement\" needs at least two ListItem entries.");
        items.forEach((it, i) => {
            const last = i === items.length - 1;
            need(it && present(it.position) && present(it.name || (it.item && it.item.name)), "error", "schemaRequired", "itemListElement[" + i + "] needs \"position\" and \"name\".");
            if (!last) need(it && present(it.item), "error", "schemaRequired", "itemListElement[" + i + "] needs \"item\" (URL).");
        });
    }
    for (const p of placeholderPaths(node, "", [])) {
        if (p.kind === "empty") finding(findings, "warn", "schemaEmpty", file, label + ": \"" + p.path + "\" is empty.");
        else finding(findings, "error", "schemaPlaceholder", file, label + ": \"" + p.path + "\" looks like a placeholder (\"" + p.value + "\").");
    }
    return group;
}

function unescapeJs(inner) {
    return inner.replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (m, e) => {
        if (e[0] === "u" && e.length === 5) return String.fromCharCode(parseInt(e.slice(1), 16));
        if (e[0] === "x" && e.length === 3) return String.fromCharCode(parseInt(e.slice(1), 16));
        return { n: "\n", t: "\t", r: "\r", b: "\b", f: "\f", "0": "\0" }[e] || e;
    });
}

// Balanced {...} starting at `start`, skipping string contents.
function balancedObject(text, start) {
    let depth = 0;
    let quote = null;
    for (let i = start; i < text.length; i++) {
        const ch = text[i];
        if (quote) {
            if (ch === "\\") i++;
            else if (ch === quote) quote = null;
        } else if (ch === "\"" || ch === "'" || ch === "`") quote = ch;
        else if (ch === "{") depth++;
        else if (ch === "}" && --depth === 0) return text.slice(start, i + 1);
    }
    return null;
}

// JSON-LD written in workflow JS: a string literal holding the whole JSON, or a strict-JSON
// object literal. Anything built by concatenation or with variables is reported as unparsed.
function scriptJsonLd(text) {
    const out = [];
    const literal = /'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g;
    let m;
    while ((m = literal.exec(text))) {
        const inner = unescapeJs(m[0].slice(1, -1));
        if (inner === "@context") {
            const open = text.lastIndexOf("{", m.index);
            const obj = open >= 0 ? balancedObject(text, open) : null;
            if (obj && open + obj.length > m.index) {
                out.push({ text: obj });
                literal.lastIndex = open + obj.length;
            } else out.push({ text: null });
        } else if (/"@context"\s*:/.test(inner)) {
            out.push({ text: inner.trim().startsWith("{") || inner.trim().startsWith("[") ? inner.trim() : null });
        }
    }
    return out;
}

function schemaSite(dir) {
    const site = scanSite(dir);
    const findings = [];
    const blocks = [];
    const sources = [];
    for (const file of site.files) for (const b of jsonLdBlocks(file.html)) sources.push(Object.assign({ file: file.rel, html: true }, b));
    for (const s of site.scripts) for (const b of scriptJsonLd(s.text)) sources.push(Object.assign({ file: s.rel, html: false }, b));
    for (const src of sources) {
        const entry = { file: src.file, status: "ok", types: [] };
        blocks.push(entry);
        if (src.text == null || (src.html && /^\$\{[^}]*\}$/.test(src.text)) || (src.tag && isDynamic(src.text))) {
            entry.status = "dynamic";
            continue;
        }
        let json;
        try { json = JSON.parse(src.text); } catch (e) {
            if (!src.html || isDynamic(src.text)) { entry.status = "dynamic"; continue; }
            entry.status = "invalid";
            finding(findings, "error", "schemaInvalidJson", src.file, "A JSON-LD block is not valid JSON (" + e.message.slice(0, 80) + ").");
            continue;
        }
        const roots = Array.isArray(json) ? json : [json];
        if (roots.some(r => r && typeof r === "object" && !/schema\.org/i.test(String(r["@context"] || "")))) {
            finding(findings, "warn", "schemaContext", src.file, "A JSON-LD block has no schema.org @context.");
        }
        for (const node of nodesOf(json)) {
            entry.types.push(...typesOf(node));
            checkNode(node, src.file, findings);
        }
    }
    const found = new Set(blocks.flatMap(b => b.types));
    const missingTypes = Object.keys(TYPE_GROUPS).filter(g => !TYPE_GROUPS[g].some(t => found.has(t)));
    return Object.assign({ check: "schema", root: site.root, blocks: blocks.length,
        dynamicBlocks: blocks.filter(b => b.status === "dynamic").length,
        types: Array.from(found).sort(), missingTypes }, tally(findings), { findings, blockList: blocks });
}

// ---------------------------------------------------------------- drift

const sha256 = text => crypto.createHash("sha256").update(text).digest("hex");

function findRobots(site) {
    const file = site.named("robots.txt")[0];
    if (file) {
        const text = readText(path.join(site.root, file));
        if (text != null) return { source: file, text };
    }
    // Pattern A (palbuilder-seo crawler-files.md): robots.txt as a string in the web workflow.
    for (const s of site.scripts) {
        const literal = /'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g;
        let m;
        while ((m = literal.exec(s.text))) {
            const inner = unescapeJs(m[0].slice(1, -1));
            if (/^\s*User-agent\s*:/im.test(inner)) return { source: s.rel + " (workflow string)", text: inner };
        }
    }
    return null;
}

function snapshotSite(dir) {
    const site = scanSite(dir);
    const routes = {};
    for (const file of site.files.filter(f => f.document)) {
        const assembled = assemble(file, site);
        const head = extractHead(assembled.html);
        const types = [];
        for (const b of jsonLdBlocks(assembled.html)) {
            try { for (const n of nodesOf(JSON.parse(b.text))) types.push(...typesOf(n)); } catch (e) { types.push("(dynamic)"); }
        }
        routes[routeFor(file.rel)] = {
            file: file.rel,
            title: head.titles[0] == null ? null : head.titles[0],
            description: head.descriptions[0] == null ? null : head.descriptions[0],
            canonical: head.canonicals[0] == null ? null : head.canonicals[0],
            h1: head.h1s,
            jsonLdTypes: Array.from(new Set(types)).sort()
        };
    }
    const robots = findRobots(site);
    return { version: 1, createdAt: new Date().toISOString(), routes, robotsTxtHash: robots ? sha256(robots.text) : null };
}

const DRIFT_FIELDS = ["title", "description", "canonical", "h1", "jsonLdTypes"];

function diffSnapshots(before, after) {
    const added = Object.keys(after.routes).filter(r => !(r in before.routes)).sort();
    const removed = Object.keys(before.routes).filter(r => !(r in after.routes)).sort();
    const changed = [];
    for (const route of Object.keys(after.routes).filter(r => r in before.routes).sort()) {
        for (const field of DRIFT_FIELDS) {
            const a = before.routes[route][field];
            const b = after.routes[route][field];
            if (JSON.stringify(a === undefined ? null : a) !== JSON.stringify(b === undefined ? null : b)) changed.push({ route, field, before: a, after: b });
        }
    }
    const robotsChanged = (before.robotsTxtHash || null) !== (after.robotsTxtHash || null);
    return { added, removed, changed, robotsChanged, drift: added.length + removed.length + changed.length + (robotsChanged ? 1 : 0) };
}

function driftSite(dir, { mode = "diff", baseline } = {}) {
    const root = path.resolve(dir);
    const file = path.resolve(root, baseline || DEFAULT_BASELINE);
    const current = snapshotSite(root);
    if (mode === "snapshot") {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, JSON.stringify(current, null, 2) + "\n");
        return { check: "drift", mode, baseline: file, routes: Object.keys(current.routes).length, robotsTxtHash: current.robotsTxtHash, errors: 0, warnings: 0, findings: [] };
    }
    let before;
    try { before = JSON.parse(fs.readFileSync(file, "utf8")); } catch (e) {
        return { check: "drift", mode, baseline: file, errors: 1, warnings: 0, missingBaseline: true,
            findings: [{ severity: "error", rule: "baselineMissing", file, message: "No readable SEO baseline. Run the drift check with snapshot first." }] };
    }
    if (!before || typeof before.routes !== "object") {
        return { check: "drift", mode, baseline: file, errors: 1, warnings: 0,
            findings: [{ severity: "error", rule: "baselineInvalid", file, message: "The SEO baseline has no routes object." }] };
    }
    return Object.assign({ check: "drift", mode, baseline: file, baselineCreatedAt: before.createdAt || null, errors: 0, warnings: 0, findings: [] }, diffSnapshots(before, current));
}

// ---------------------------------------------------------------- agentic

function parseRobots(text) {
    const groups = [];
    let current = null;
    let lastWasAgent = false;
    for (const raw of String(text).split(/\r?\n/)) {
        const line = raw.replace(/#.*/, "").trim();
        const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
        if (!m) continue;
        const key = m[1].toLowerCase();
        const value = m[2].trim();
        if (key === "user-agent") {
            if (!current || !lastWasAgent) { current = { agents: [], rules: [] }; groups.push(current); }
            current.agents.push(value.toLowerCase());
            lastWasAgent = true;
        } else {
            if (current && (key === "allow" || key === "disallow")) current.rules.push({ type: key, path: value });
            lastWasAgent = false;
        }
    }
    return groups;
}

// RFC 9309: the most specific matching group wins, else "*"; then the longest matching rule
// (Allow wins a tie) decides the root path.
function botAccess(groups, bot) {
    const token = bot.toLowerCase();
    let group = groups.filter(g => g.agents.includes(token));
    let matched = "specific";
    if (!group.length) { group = groups.filter(g => g.agents.includes("*")); matched = group.length ? "*" : "none"; }
    const rules = group.flatMap(g => g.rules).filter(r => r.path !== "");
    const rootRules = rules.filter(r => r.path === "/" || r.path === "/*" || r.path === "*");
    let rootBlocked = false;
    if (rootRules.length) {
        const allow = rootRules.some(r => r.type === "allow");
        rootBlocked = !allow && rootRules.some(r => r.type === "disallow");
    }
    const partial = !rootBlocked && rules.some(r => r.type === "disallow" && !rootRules.includes(r));
    return { bot, matched, access: rootBlocked ? "blocked" : partial ? "partial" : "allowed" };
}

function checkLlms(text) {
    const issues = [];
    const lines = String(text).replace(/^\uFEFF/, "").split(/\r?\n/);
    const first = lines.find(l => l.trim() !== "");
    if (!first || !/^#\s+\S/.test(first)) issues.push(["error", "llmsH1", "llms.txt must start with an H1 title (\"# Site name\")."]);
    if (!lines.some(l => /^>\s*\S/.test(l))) issues.push(["warn", "llmsSummary", "llms.txt has no blockquote summary (\"> one-line summary\")."]);
    const h2 = lines.map((l, i) => [l, i]).filter(([l]) => /^##\s+\S/.test(l));
    if (!h2.length) issues.push(["warn", "llmsSections", "llms.txt has no H2 sections with link lists."]);
    h2.forEach(([l, i], k) => {
        const end = k + 1 < h2.length ? h2[k + 1][1] : lines.length;
        const body = lines.slice(i + 1, end);
        if (!body.some(b => /^\s*[-*]\s*\[[^\]]+\]\([^)]+\)/.test(b))) issues.push(["warn", "llmsLinks", "llms.txt section \"" + l.replace(/^##\s+/, "") + "\" has no \"- [name](url)\" link list."]);
    });
    return issues;
}

function agenticSite(dir) {
    const site = scanSite(dir);
    const findings = [];
    const robots = findRobots(site);
    let bots = [];
    if (!robots) {
        finding(findings, "warn", "robotsMissing", null, "No robots.txt file or workflow-served robots.txt string found. Every web pal needs one (palbuilder-seo crawler-files).");
    } else {
        const groups = parseRobots(robots.text);
        if (!groups.length) finding(findings, "error", "robotsNoGroups", robots.source, "robots.txt has no User-agent groups; crawlers may ignore it.");
        bots = AI_SEARCH_BOTS.map(b => Object.assign(botAccess(groups, b), { kind: "search" }))
            .concat(AI_TRAINING_BOTS.map(b => Object.assign(botAccess(groups, b), { kind: "training" })));
        for (const b of bots.filter(x => x.kind === "search" && x.access === "blocked")) {
            finding(findings, "warn", "aiSearchBlocked", robots.source, b.bot + " is blocked, so the site cannot appear in that AI search engine's answers. Allow it unless that is intended.");
        }
    }

    const llmsFile = site.named("llms.txt")[0];
    let llms = { present: false };
    if (llmsFile) {
        const text = readText(path.join(site.root, llmsFile)) || "";
        llms = { present: true, source: llmsFile };
        for (const [severity, rule, message] of checkLlms(text)) finding(findings, severity, rule, llmsFile, message);
    } else if (site.scripts.some(s => /llms\.txt/.test(s.text))) {
        llms = { present: true, source: "workflow (content not statically checked)" };
    } else {
        finding(findings, "warn", "llmsMissing", null, "No llms.txt. Add one: an H1 title, a > summary, and ## sections of [name](url) links.");
    }

    // 404 / catch-all routing. A PalBuilder web workflow sees every path (getHref); with no 404
    // branch the route switch's default serves the homepage at any URL (soft 404).
    const notFoundPage = site.rels.find(r => /(^|\/)(404|not-?found)[^/]*\.html?$/i.test(r)) || null;
    const webScripts = site.scripts.filter(s => /\.getHref\s*\(/.test(s.text));
    const handles404 = webScripts.some(s => /\b404\b|notFound|not-found/i.test(s.text));
    const routing = { notFoundPage, webWorkflows: webScripts.map(s => s.rel), handles404 };
    if (webScripts.length && !handles404) {
        const catchAll = webScripts.filter(s => /\bdefault\s*:/.test(s.text)).map(s => s.rel);
        finding(findings, "warn", "soft404Risk", webScripts.map(s => s.rel).join(", "),
            "The web workflow has no 404 handling" + (catchAll.length ? " and its route switch has a default (catch-all) branch" : "") +
            ", so unknown paths can return 200 with page content (soft 404). Render a not-found page with status 404.");
    } else if (!webScripts.length && !notFoundPage) {
        finding(findings, "warn", "notFoundMissing", null, "No 404 page (404.html or not-found page) found.");
    }
    for (const rel of site.named("_redirects")) {
        const text = readText(path.join(site.root, rel)) || "";
        if (/^\s*\/\*\s+\S+\s+200\b/m.test(text)) finding(findings, "warn", "catchAllRewrite", rel, "A /* rewrite with status 200 serves content for every unknown URL (soft 404).");
    }

    return Object.assign({ check: "agentic", root: site.root, robots: robots ? { source: robots.source } : null, bots, llms, routing },
        tally(findings), { findings });
}

// ---------------------------------------------------------------- entry + format

const CHECKS = ["lint", "schema", "drift", "agentic"];

function runLocalSeo(check, dir, opts = {}) {
    if (check === "lint") return lintSite(dir, opts);
    if (check === "schema") return schemaSite(dir);
    if (check === "drift") return driftSite(dir, opts);
    if (check === "agentic") return agenticSite(dir);
    throw new Error("Unknown SEO check \"" + check + "\". Use one of: " + CHECKS.join(", ") + ".");
}

const short = v => v == null ? "(none)" : JSON.stringify(v).slice(0, 80);

function formatLocalSeo(r) {
    const lines = [];
    if (r.check === "lint") lines.push("seo lint: " + r.pages + " page(s), " + r.files + " HTML file(s)" + (r.siteHost ? ", site host " + r.siteHost : "") + (r.dynamicValues ? ", " + r.dynamicValues + " dynamic value(s) not checked" : ""));
    if (r.check === "schema") {
        lines.push("seo schema: " + r.blocks + " JSON-LD block(s)" + (r.dynamicBlocks ? " (" + r.dynamicBlocks + " dynamic, not checked)" : "") + "; types: " + (r.types.join(", ") || "none"));
        if (r.missingTypes.length) lines.push("  No static " + r.missingTypes.join(", ") + " found.");
    }
    if (r.check === "drift" && r.mode === "snapshot") lines.push("seo drift: baseline written to " + r.baseline + " (" + r.routes + " route(s)).");
    if (r.check === "drift" && r.mode === "diff" && r.drift !== undefined) {
        lines.push("seo drift: " + r.drift + " change(s) against " + r.baseline);
        for (const x of r.added) lines.push("  + " + x);
        for (const x of r.removed) lines.push("  - " + x);
        for (const c of r.changed) lines.push("  ~ " + c.route + " " + c.field + ": " + short(c.before) + " -> " + short(c.after));
        if (r.robotsChanged) lines.push("  ~ robots.txt changed");
    }
    if (r.check === "agentic") {
        lines.push("seo agentic: robots.txt " + (r.robots ? "from " + r.robots.source : "not found") + "; llms.txt " + (r.llms.present ? "from " + r.llms.source : "not found"));
        for (const b of r.bots) lines.push("  " + b.bot + " (" + b.kind + "): " + b.access + (b.matched === "specific" ? "" : " via " + b.matched));
    }
    for (const f of r.findings || []) lines.push((f.severity === "error" ? "ERROR " : "WARN  ") + f.rule + (f.file ? " [" + f.file + "]" : "") + ": " + f.message);
    lines.push(r.errors + " error(s), " + r.warnings + " warning(s).");
    return lines.join("\n");
}

module.exports = {
    CHECKS, DEFAULT_BASELINE, AI_SEARCH_BOTS, AI_TRAINING_BOTS,
    runLocalSeo, formatLocalSeo, lintSite, schemaSite, driftSite, agenticSite,
    snapshotSite, diffSnapshots, parseRobots, botAccess, checkLlms, scanSite
};
