"use strict";
// Lighthouse runner/parser and its advisory integration into runSeoAudit. The runner is
// stubbed: no npx, no Chrome.

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { runLighthouse, parseLhr, defaultRunner } = require("../src/core/lighthouse");
const { runSeoAudit, formatSeoAudit } = require("../src/core/seoAudit");
const { seoEnvelopeResults, lighthouseEnvelopeField } = require("../src/mcp/tools");

const LHR = {
    lighthouseVersion: "13.6.0",
    categories: {
        performance: { score: 0.62 },
        accessibility: { score: 0.88 },
        "best-practices": { score: 1 },
        seo: { score: 0.92 },
        "agentic-browsing": { score: null }
    },
    audits: {
        "largest-contentful-paint": { id: "largest-contentful-paint", title: "Largest Contentful Paint", score: 0.3, displayValue: "4.1 s" },
        "render-blocking-resources": {
            id: "render-blocking-resources", title: "Eliminate render-blocking resources", score: 0.5, displayValue: "Potential savings of 600 ms",
            metricSavings: { FCP: 600, LCP: 600, CLS: 0 },
            details: { overallSavingsMs: 600, items: [
                { url: "https://x.test/a.css" }, { url: "https://x.test/b.css" },
                { url: "https://x.test/c.css" }, { url: "https://x.test/d.css" }
            ] }
        },
        "image-alt": {
            id: "image-alt", title: "Image elements do not have [alt] attributes", score: 0,
            details: { items: [{ node: { selector: "body > img", snippet: "<img src=\"hero.png\">" } }] }
        },
        "color-contrast": { id: "color-contrast", title: "Contrast ok", score: 0.9 },
        "uses-http2": { id: "uses-http2", title: "Informative", score: null },
        "is-on-https": { id: "is-on-https", title: "Uses HTTPS", score: 1 }
    }
};

function tmpWs() { return fs.mkdtempSync(path.join(os.tmpdir(), "palsync-lh-")); }

// Stub runner: records args and writes the fixture LHR + HTML the way real Lighthouse names
// them: strip path.extname from --output-path, then append .report.json/.report.html.
// Like real Lighthouse, it copies --extra-headers into configSettings and the HTML.
function stubRunner(calls, lhr = LHR) {
    return async (cmd, args) => {
        calls.push({ cmd, args });
        const out = args.find(a => a.startsWith("--output-path=")).slice("--output-path=".length);
        const base = out.slice(0, out.length - path.extname(out).length);
        const extra = args.find(a => a.startsWith("--extra-headers="));
        const headers = extra ? JSON.parse(extra.slice("--extra-headers=".length)) : undefined;
        const full = Object.assign({}, lhr, { configSettings: { formFactor: "mobile", extraHeaders: headers } });
        fs.writeFileSync(base + ".report.json", JSON.stringify(full));
        fs.writeFileSync(base + ".report.html", "<html><script>window.__LIGHTHOUSE_JSON__ = " + JSON.stringify(full) + ";</script></html>");
        return { code: 0, stdout: "", stderr: "" };
    };
}

test("runLighthouse spawns npx lighthouse@13 headless with Cookie extra-headers and parses the LHR", async () => {
    const ws = tmpWs();
    const calls = [];
    const r = await runLighthouse("https://x.test/index.html", { cookieHeader: "sid=abc; t=1", workspaceDir: ws, name: "index.html", runner: stubRunner(calls) });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].cmd, "npx");
    const args = calls[0].args;
    assert.deepStrictEqual(args.slice(0, 3), ["-y", "lighthouse@13", "https://x.test/index.html"]);
    assert.ok(args.includes("--output=json") && args.includes("--output=html"));
    assert.ok(args.includes("--chrome-flags=--headless=new"));
    const extra = args.find(a => a.startsWith("--extra-headers="));
    assert.deepStrictEqual(JSON.parse(extra.slice("--extra-headers=".length)), { Cookie: "sid=abc; t=1" });

    assert.deepStrictEqual(r.scores, { performance: 62, accessibility: 88, "best-practices": 100, seo: 92, "agentic-browsing": null });
    assert.deepStrictEqual(r.failed.map(a => a.id), ["image-alt", "largest-contentful-paint", "render-blocking-resources"]);
    const rbr = r.failed.find(a => a.id === "render-blocking-resources");
    assert.equal(rbr.title, "Eliminate render-blocking resources");
    assert.equal(rbr.displayValue, "Potential savings of 600 ms");
    assert.deepStrictEqual(rbr.savings, { FCP: 600, LCP: 600, ms: 600 });
    assert.equal(rbr.items.length, 3);
    assert.deepStrictEqual(rbr.items[0], { url: "https://x.test/a.css" });
    assert.deepStrictEqual(r.failed.find(a => a.id === "image-alt").items, [{ selector: "body > img", snippet: "<img src=\"hero.png\">" }]);
    for (const a of r.failed) for (const k of ["id", "title", "displayValue", "savings", "items"]) assert.ok(k in a, k);

    // Page "index.html": the expected path matches what Lighthouse really writes (no dots in the base).
    assert.equal(r.report.json, path.join(".palsync", "lighthouse", "index_html.report.json"));
    assert.equal(r.report.html, path.join(".palsync", "lighthouse", "index_html.report.html"));
    assert.ok(fs.existsSync(path.join(ws, r.report.json)));
    assert.ok(fs.existsSync(path.join(ws, r.report.html)));

    // The session cookie never stays in the saved reports.
    const json = fs.readFileSync(path.join(ws, r.report.json), "utf8");
    const html = fs.readFileSync(path.join(ws, r.report.html), "utf8");
    for (const text of [json, html]) {
        assert.ok(!text.includes("sid=abc"), "cookie leaked");
        assert.ok(!text.includes(JSON.stringify("sid=abc; t=1").slice(1, -1)), "escaped cookie leaked");
    }
    assert.equal(JSON.parse(json).configSettings.extraHeaders, undefined);
    assert.equal(JSON.parse(json).configSettings.formFactor, "mobile");
    assert.match(html, /\[redacted\]/);
});

test("runLighthouse redacts a JSON-escaped cookie value from the HTML report", async () => {
    const ws = tmpWs();
    const cookie = "sid=\"q\\x\"";
    const r = await runLighthouse("https://x.test/", { cookieHeader: cookie, workspaceDir: ws, name: "a.b.html", runner: stubRunner([]) });
    assert.equal(r.report.json, path.join(".palsync", "lighthouse", "a_b_html.report.json"));
    for (const p of [r.report.json, r.report.html]) {
        const text = fs.readFileSync(path.join(ws, p), "utf8");
        assert.ok(!text.includes(cookie) && !text.includes(JSON.stringify(cookie).slice(1, -1)), p);
    }
});

test("runLighthouse leaves no cookie in saved reports when the JSON report is unparsable", async () => {
    const ws = tmpWs();
    const cookie = "sid=secret\"v";
    const runner = async (cmd, args) => {
        const out = args.find(a => a.startsWith("--output-path=")).slice("--output-path=".length);
        const base = out.slice(0, out.length - path.extname(out).length);
        fs.writeFileSync(base + ".report.json", "{not json " + cookie);
        fs.writeFileSync(base + ".report.html", "<html>" + cookie + " " + JSON.stringify(cookie) + "</html>");
        return { code: 0, stdout: "", stderr: "" };
    };
    const r = await runLighthouse("https://x.test/", { cookieHeader: cookie, workspaceDir: ws, name: "index.html", runner });
    assert.equal(r.skipped, true);
    assert.match(r.reason, /unreadable/);
    const dir = path.join(ws, ".palsync", "lighthouse");
    for (const f of fs.readdirSync(dir)) {
        const text = fs.readFileSync(path.join(dir, f), "utf8");
        assert.ok(!text.includes(cookie) && !text.includes(JSON.stringify(cookie).slice(1, -1)), "cookie kept in " + f);
    }
});

test("runLighthouse removes stale JSON and HTML reports before a run", async () => {
    const ws = tmpWs();
    const dir = path.join(ws, ".palsync", "lighthouse");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "index_html.report.json"), JSON.stringify(LHR));
    fs.writeFileSync(path.join(dir, "index_html.report.html"), "<html>old</html>");
    const r = await runLighthouse("https://x.test/", { workspaceDir: ws, name: "index.html", runner: async () => ({ code: 1, stdout: "", stderr: "boom" }) });
    assert.equal(r.skipped, true);
    assert.match(r.reason, /boom/);
    assert.ok(!fs.existsSync(path.join(dir, "index_html.report.json")));
    assert.ok(!fs.existsSync(path.join(dir, "index_html.report.html")));
});

test("parseLhr ignores non-object items before taking at most 3", () => {
    const r = parseLhr({ categories: {}, audits: { x: { id: "x", title: "X", score: 0, details: { items: [null, "s", 5, { url: "u1" }, { url: "u2" }, { url: "u3" }, { url: "u4" }] } } } });
    assert.deepStrictEqual(r.failed[0].items, [{ url: "u1" }, { url: "u2" }, { url: "u3" }]);
});

test("defaultRunner timeout kills the whole process group (no orphaned grandchild)", { skip: process.platform === "win32" }, async () => {
    const ws = tmpWs();
    const pidFile = path.join(ws, "grandchild.pid");
    const script = "const { spawn } = require('child_process'); const fs = require('fs');"
        + "const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });"
        + "fs.writeFileSync(" + JSON.stringify(pidFile) + ", String(c.pid)); setInterval(() => {}, 1000);";
    await assert.rejects(defaultRunner(process.execPath, ["-e", script], { timeoutMs: 1500 }), /timed out/);
    const pid = Number(fs.readFileSync(pidFile, "utf8"));
    let alive = true;
    for (let i = 0; i < 40 && alive; i++) {
        try { process.kill(pid, 0); await new Promise(r => setTimeout(r, 50)); } catch (e) { alive = false; }
    }
    assert.equal(alive, false, "grandchild still running");
});

test("parseLhr drops passing (>= 0.9) and null-score audits", () => {
    const r = parseLhr(LHR);
    assert.ok(!r.failed.some(a => a.id === "color-contrast" || a.id === "uses-http2" || a.id === "is-on-https"));
});

test("runLighthouse skips with a reason when npx is missing, the run fails, or it times out", async () => {
    const ws = tmpWs();
    const enoent = await runLighthouse("https://x.test/", { workspaceDir: ws, runner: async () => { const e = new Error("spawn npx ENOENT"); e.code = "ENOENT"; throw e; } });
    assert.equal(enoent.skipped, true);
    assert.match(enoent.reason, /npx not found/);

    const fail = await runLighthouse("https://x.test/", { workspaceDir: ws, runner: async () => ({ code: 1, stdout: "", stderr: "Runtime error\nNo Chrome installations found." }) });
    assert.equal(fail.skipped, true);
    assert.match(fail.reason, /No Chrome installations found/);

    const slow = await runLighthouse("https://x.test/", { workspaceDir: ws, timeoutMs: 20, runner: () => new Promise(() => {}) });
    assert.equal(slow.skipped, true);
    assert.match(slow.reason, /timed out/);
});

function fakeInstance(pages) {
    return {
        opened: true, base: "https://x.test/",
        cookieHeader: () => "sid=abc",
        async fetchPath(p) {
            if (p === "robots.txt") return { url: "https://x.test/robots.txt", status: 200, contentType: "text/plain", html: "User-agent: *\nAllow: /\nSitemap: https://x.test/sitemap.xml\n" };
            if (p === "sitemap.xml") return { url: "https://x.test/sitemap.xml", status: 200, contentType: "application/xml", html: "<?xml version=\"1.0\"?><urlset><url><loc>https://x.test/</loc></url></urlset>" };
            if (p in pages) return { url: "https://x.test/" + p, status: 200, contentType: "text/html", html: pages[p] };
            return { url: "https://x.test/" + p, status: 404, contentType: "text/html", html: "nope" };
        }
    };
}

const PAGE = "<!doctype html><html lang=\"en\"><head><title>Hello there world page</title></head><body><h1>Hi</h1></body></html>";

function wsWithPages(names) {
    const ws = tmpWs();
    fs.writeFileSync(path.join(ws, "pal.json"), JSON.stringify({ pages: { entry: names.map(n => ({ string: n })) } }));
    return ws;
}

test("runSeoAudit runs Lighthouse on every HTTP 200 page, adds a lowest-score summary, and never adds errors", async () => {
    const ws = wsWithPages(["index.html", "about.html", "gone.html"]);
    const inst = fakeInstance({ "index.html": PAGE, "about.html": PAGE });
    const calls = [];
    const withLh = await runSeoAudit({}, "g", {}, ws, { deps: { openInstanceSession: async () => inst, lighthouseRunner: stubRunner(calls) } });
    const without = await runSeoAudit({}, "g", {}, ws, { lighthouse: false, deps: { openInstanceSession: async () => inst, lighthouseRunner: stubRunner([]) } });

    assert.deepStrictEqual(calls.map(c => c.args[2]), ["https://x.test/index.html", "https://x.test/about.html"]);
    assert.ok(calls.every(c => c.args.includes("--extra-headers=" + JSON.stringify({ Cookie: "sid=abc" }))));
    const byName = Object.fromEntries(withLh.pages.map(p => [p.page, p]));
    assert.equal(byName["index.html"].lighthouse.scores.performance, 62);
    assert.equal(byName["gone.html"].lighthouse, undefined);
    assert.deepStrictEqual(withLh.lighthouseSummary.lowest, { performance: 62, accessibility: 88, "best-practices": 100, seo: 92 });
    assert.equal(withLh.lighthouseSummary.ran, 2);

    // AC-3: low Lighthouse scores leave errors and warnings unchanged.
    assert.equal(withLh.errors, without.errors);
    assert.equal(withLh.warnings, without.warnings);
    assert.equal(byName["index.html"].errors, without.pages[0].errors);

    // Opt-out: no runner calls, explicit skip summary.
    assert.ok(without.pages.every(p => p.lighthouse === undefined));
    assert.equal(without.lighthouseSummary.disabled, true);
    assert.match(formatSeoAudit(without), /Lighthouse \(advisory\): skipped — disabled/);
});

test("runSeoAudit reports lighthouse skipped with a reason when the run fails, and still completes", async () => {
    const ws = wsWithPages(["index.html"]);
    const res = await runSeoAudit({}, "g", {}, ws, { deps: {
        openInstanceSession: async () => fakeInstance({ "index.html": PAGE }),
        lighthouseRunner: async () => { const e = new Error("spawn npx ENOENT"); e.code = "ENOENT"; throw e; }
    } });
    assert.equal(res.audited, true);
    assert.equal(res.pages[0].lighthouse.skipped, true);
    assert.match(res.pages[0].lighthouse.reason, /npx not found/);
    assert.equal(res.lighthouseSummary.skipped, 1);
    assert.ok(!seoEnvelopeResults(res).findings.some(f => f.severity === "error" && /lighthouse/.test(f.rule)));
});

test("runSeoAudit runs Lighthouse on the landing page in the no-pages path", async () => {
    const ws = tmpWs();
    const calls = [];
    const res = await runSeoAudit({}, "g", {}, ws, { deps: {
        runPreview: async () => ({ previewed: true, agentVisible: true, kind: "web", url: "https://x.test/tok", finalUrl: "https://x.test/index.html", status: 200, html: PAGE }),
        openInstanceSession: async () => fakeInstance({}),
        lighthouseRunner: stubRunner(calls)
    } });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].args[2], "https://x.test/index.html");
    assert.equal(res.lighthouse.scores.performance, 62);
    assert.equal(res.lighthouseSummary.lowest.performance, 62);
    assert.match(formatSeoAudit(res), /Lighthouse \(advisory\): performance 62/);
});

test("formatSeoAudit: noindex header names Lighthouse, and failed Lighthouse audits are not fully clean", () => {
    const lh = { scores: { performance: 50 }, failed: [{ id: "lcp", title: "LCP", score: 0.2, displayValue: null, savings: null, items: [] }] };
    const text = formatSeoAudit({ pages: [
        { page: "a.html", findings: [], noindex: true, lighthouse: lh },
        { page: "b.html", findings: [], lighthouse: lh },
        { page: "c.html", findings: [], lighthouse: { scores: { performance: 100 }, failed: [] } },
        { page: "d.html", findings: [], noindex: true }
    ], errors: 0, warnings: 0, pageCount: 4 });
    assert.match(text, /a\.html \(noindex — SEO warnings suppressed; Lighthouse still shown\):/);
    assert.ok(!/a\.html \(noindex — warnings suppressed\)/.test(text));
    assert.match(text, /2\/4 pages fully clean\./);
});

test("formatter and envelope show bounded per-page Lighthouse scores and failed audits as warnings", async () => {
    const ws = wsWithPages(["index.html"]);
    const many = JSON.parse(JSON.stringify(LHR));
    for (let i = 0; i < 20; i++) many.audits["extra-" + i] = { id: "extra-" + i, title: "Extra " + i, score: 0.5 };
    const res = await runSeoAudit({}, "g", {}, ws, { deps: { openInstanceSession: async () => fakeInstance({ "index.html": PAGE }), lighthouseRunner: stubRunner([], many) } });

    const text = formatSeoAudit(res);
    assert.match(text, /lowest per category: performance 62 · accessibility 88/);
    assert.match(text, /WARNING lighthouse:image-alt — Image elements do not have \[alt\] attributes at body > img/);
    assert.match(text, /more failed audit\(s\) in the full report/);
    assert.equal((text.match(/WARNING lighthouse:/g) || []).length, 8);

    const lhFindings = seoEnvelopeResults(res).findings.filter(f => f.rule.startsWith("lighthouse:"));
    assert.equal(lhFindings.length, 8);
    assert.ok(lhFindings.every(f => f.severity === "warn" && f.file === "index.html"));
    const field = lighthouseEnvelopeField(res);
    assert.equal(field.advisory, true);
    assert.equal(field.pages["index.html"].performance, 62);
    assert.equal(field.pages["index.html"].failed, 23);
});
