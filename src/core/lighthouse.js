"use strict";
// Advisory Google Lighthouse run against the pal's TEST INSTANCE (same session pal_seo_audit
// opens). Spawns `npx -y lighthouse@13` with the user's local Chrome; no npm dependency. Results
// are warnings only: they never add to audit errors, exit codes, or push gates (AGENTS.md
// validator rule policy). The runner is injectable so tests stub it (no real Chrome in tests).

const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");

const LIGHTHOUSE_PKG = "lighthouse@13";
const DEFAULT_TIMEOUT_MS = 120000;
const PASS_SCORE = 0.9;
const MAX_ITEMS = 3;
const SNIPPET_CHARS = 160;

// Default runner: spawn npx, collect output, kill on timeout. Resolves { code, stdout, stderr };
// rejects on spawn failure (e.g. ENOENT when npx is missing) or timeout.
function defaultRunner(cmd, args, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    return new Promise((resolve, reject) => {
        let child;
        try { child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] }); }
        catch (e) { reject(e); return; }
        let stdout = "", stderr = "", done = false;
        const timer = setTimeout(() => {
            if (done) return;
            done = true;
            try { child.kill("SIGKILL"); } catch (e) { /* already gone */ }
            reject(new Error("timed out after " + Math.round(timeoutMs / 1000) + " s"));
        }, timeoutMs);
        child.stdout.on("data", d => { if (stdout.length < 65536) stdout += d; });
        child.stderr.on("data", d => { if (stderr.length < 65536) stderr += d; });
        child.on("error", e => { if (done) return; done = true; clearTimeout(timer); reject(e); });
        child.on("close", code => { if (done) return; done = true; clearTimeout(timer); resolve({ code, stdout, stderr }); });
    });
}

function slugFor(name) {
    const s = String(name || "page").replace(/[^A-Za-z0-9._-]+/g, "_").replace(/^[._]+/, "");
    return s || "page";
}

function buildArgs(url, { cookieHeader, outputBase }) {
    const args = ["-y", LIGHTHOUSE_PKG, url,
        "--output=json", "--output=html", "--output-path=" + outputBase,
        "--chrome-flags=--headless=new", "--quiet"];
    if (cookieHeader) args.push("--extra-headers=" + JSON.stringify({ Cookie: cookieHeader }));
    return args;
}

function compactSavings(audit) {
    const out = {};
    const ms = audit.metricSavings || {};
    for (const k of Object.keys(ms)) if (typeof ms[k] === "number" && ms[k] > 0) out[k] = Math.round(ms[k]);
    const d = audit.details || {};
    if (typeof d.overallSavingsMs === "number" && d.overallSavingsMs > 0) out.ms = Math.round(d.overallSavingsMs);
    if (typeof d.overallSavingsBytes === "number" && d.overallSavingsBytes > 0) out.bytes = Math.round(d.overallSavingsBytes);
    return Object.keys(out).length ? out : null;
}

function compactItems(audit) {
    const items = ((audit.details || {}).items || []).slice(0, MAX_ITEMS);
    const out = [];
    for (const it of items) {
        if (!it || typeof it !== "object") continue;
        const node = it.node && typeof it.node === "object" ? it.node : null;
        const item = {};
        if (node && node.selector) item.selector = String(node.selector);
        if (node && node.snippet) item.snippet = String(node.snippet).slice(0, SNIPPET_CHARS);
        const url = typeof it.url === "string" ? it.url : typeof it.source === "object" && it.source && it.source.url ? it.source.url : null;
        if (url) item.url = url;
        if (Object.keys(item).length) out.push(item);
    }
    return out;
}

// Parse a Lighthouse result (LHR) into the token-efficient shape: category scores 0-100 and
// failed audits (score non-null and < 0.9), worst first, each with at most 3 items.
function parseLhr(lhr) {
    const scores = {};
    for (const [id, cat] of Object.entries((lhr && lhr.categories) || {})) {
        scores[id] = cat && typeof cat.score === "number" ? Math.round(cat.score * 100) : null;
    }
    const failed = [];
    for (const [id, audit] of Object.entries((lhr && lhr.audits) || {})) {
        if (!audit || typeof audit.score !== "number" || audit.score >= PASS_SCORE) continue;
        failed.push({
            id: audit.id || id,
            title: audit.title || id,
            score: audit.score,
            displayValue: audit.displayValue || null,
            savings: compactSavings(audit),
            items: compactItems(audit)
        });
    }
    failed.sort((a, b) => a.score - b.score);
    return { scores, failed, lighthouseVersion: (lhr && lhr.lighthouseVersion) || null };
}

function lastLine(text) {
    const lines = String(text || "").split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    return lines.length ? lines[lines.length - 1].slice(0, 300) : "";
}

// Run Lighthouse on one URL. Never throws: failures return { skipped: true, reason }.
async function runLighthouse(url, { cookieHeader = "", workspaceDir, name = "page", runner = defaultRunner, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    const outDir = path.join(workspaceDir || process.cwd(), ".palsync", "lighthouse");
    const outputBase = path.join(outDir, slugFor(name));
    const jsonPath = outputBase + ".report.json";
    const htmlPath = outputBase + ".report.html";
    try {
        fs.mkdirSync(outDir, { recursive: true });
        try { fs.unlinkSync(jsonPath); } catch (e) { /* no old report */ }
        let timer;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new Error("timed out after " + Math.round(timeoutMs / 1000) + " s")), timeoutMs);
        });
        let r;
        try { r = await Promise.race([runner("npx", buildArgs(url, { cookieHeader, outputBase }), { timeoutMs }), timeout]); }
        finally { clearTimeout(timer); }
        if (!fs.existsSync(jsonPath)) {
            const why = lastLine(r && r.stderr) || lastLine(r && r.stdout) || "no report written";
            return { skipped: true, reason: "Lighthouse failed (exit " + (r ? r.code : "?") + "): " + why };
        }
        const parsed = parseLhr(JSON.parse(fs.readFileSync(jsonPath, "utf8")));
        const rel = p => path.relative(workspaceDir || process.cwd(), p);
        return Object.assign(parsed, { report: { json: rel(jsonPath), html: fs.existsSync(htmlPath) ? rel(htmlPath) : null } });
    } catch (e) {
        const msg = e && e.code === "ENOENT" ? "npx not found (install Node.js/npm)" : (e && e.message ? e.message : String(e));
        return { skipped: true, reason: "Lighthouse did not run: " + msg };
    }
}

// Lowest score per category across pages that ran.
function summarizeLighthouse(results) {
    const lowest = {};
    let ran = 0, skipped = 0;
    for (const r of results) {
        if (!r) continue;
        if (r.skipped) { skipped++; continue; }
        ran++;
        for (const [cat, score] of Object.entries(r.scores || {})) {
            if (typeof score !== "number") continue;
            if (!(cat in lowest) || score < lowest[cat]) lowest[cat] = score;
        }
    }
    return { ran, skipped, lowest };
}

module.exports = { runLighthouse, parseLhr, summarizeLighthouse, buildArgs, defaultRunner, DEFAULT_TIMEOUT_MS, LIGHTHOUSE_PKG };
