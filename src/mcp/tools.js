
// The palsync MCP tools. Each `run(ctx, args)` is a plain async function (so it's directly
// testable); server.js wraps them for the MCP SDK. ctx = { session, record, workspaceDir,
// lifecycle, persist() }. Datasets/dataviews are never created or destroyed by any tool; Data and
// DataList ARE, via pal_data_set/pal_data_delete/pal_datalist_set/pal_datalist_delete (core/dataObjects.js).
const { z } = require("zod");
const { pull } = require("../core/pull");
const { push } = require("../core/push");
const { runTest } = require("../core/test");
const { runTunnelAction, listTunnelWorkflows, matchTunnelWorkflow, resolvePayloadPath, validateOutFileName, saveTunnelResponse, formatSavedSummary } = require("../core/tunnel");
const { retrieveServerDebug } = require("../core/debug");
const { runPreview, fetchPagePath, checkExpect, extractSelector } = require("../core/preview");
const { runScreenshot } = require("../core/screenshot");
const { runExercise, formatExercise, applyRunId, redactStepValues, redactSecretForms } = require("../core/exercise");
const { mergeWorkspace, formatMerge } = require("../core/merge");
const { runSeoAudit } = require("../core/seoAudit");
const { runLocalSeo } = require("../core/seoLocal");
const { runRegression, captureBaseline, captureApproval } = require("../core/regression");
const { readGoal, lintGoal, formatGoalLint } = require("../core/goal");
const { syncDatasets } = require("../core/datasets");
const { upsertData, deleteData, upsertDataList, deleteDataList } = require("../core/dataObjects");
const { validateWorkspace, formatValidation: formatLint } = require("../core/validate");
const { buildImpactSnapshot } = require("../core/validate/snapshot");
const {
    buildStructuralImpact,
    resolveImpactTarget,
    formatImpactResult,
    createImpactError,
} = require("../core/impactContext");
const { appendToolEvidence } = require("../core/usage");
const { buildSessionStats, formatSessionStats } = require("../core/sessionStats");
const { executeDatasetQuery } = require("../core/datasetQuery");
const palsyncfile = require("../core/palsyncfile");
const { onDemandSyncSections } = require("../launcher/contextInject");
const { routeItems } = require("../core/piHelpers");
const { openUrl } = require("../platform/openUrl");
const { run: runAst, envelopeProjection: astEnvelopeProjection } = require("../core/palAst");
const { fetchAndExtract, fetchResourceFile } = require("../core/resources");
const { fetchRepoFiles } = require("../core/repoFetch");
const validationSwitch = require("../core/validationSwitch");
const {
    createWorkHistoryRun,
    writeArtifactFile,
    writeContentAddressedArtifact,
    writeRunMetadata,
    writeRunNotes
} = require("./workHistory");
const { stableStringify } = require("../core/stableStringify");
const { serializeEnvelope } = require("./envelope");
const fs = require("fs");
const pathMod = require("path");

function evidenceSessionId(ctx) {
    const value = ctx && ctx.requestMeta && ctx.requestMeta["palsync/sessionId"];
    return typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined;
}

const diagnosticInputShape = {
    detail: z.enum(["summary", "normal", "full"]).optional(),
    maxDiagnostics: z.number().int().positive().optional(),
    maxBytes: z.number().int().positive().optional(),
    includePassing: z.boolean().optional(),
    includeDebug: z.boolean().optional()
};

function envelopeOptions(args) {
    return {
        detail: args.detail,
        maxDiagnostics: args.maxDiagnostics,
        maxBytes: args.maxBytes,
        includePassing: args.includePassing,
        includeDebug: args.includeDebug
    };
}

function envelopeFields(workspaceDir, tool, source, args, projection = source, extraFields = null) {
    const options = Object.assign(envelopeOptions(args), { envelopeSource: projection, extraFields });
    const serialized = serializeEnvelope(workspaceDir, tool, source, options);
    return {
        message: serialized.message,
        envelope: serialized.envelope,
        _usage: { rawBytes: serialized.rawBytes }
    };
}

function testEnvelopeProjection(source) {
    return {
        ok: source.ok,
        filesChecked: source.filesChecked,
        findings: source.findings,
        debug: source.debug
    };
}

function testActionFields(source) {
    return {
        ran: !!source.ran,
        validated: !!source.validated,
        kind: source.kind || null,
        jobId: source.jobId || null,
        compileOnly: true
    };
}

function testPreviewStatus(res, preview) {
    if (res.validated && res.kind === "console-system") {
        return "Workflow validated on the server. Live preview is not applicable: console-system workflows are backend jobs with no rendered page.";
    }
    if (res._previewUrl && preview) {
        return null;
    }
    if (res._previewUrl) {
        return "Live preview available but NOT opened (auto-mode default). For human review, call pal_test with preview:true; for agent-visible verification, use pal_screenshot or pal_exercise.";
    }
    return res.validated
        ? "Workflow validated on the server. Live preview is unavailable."
        : "No live preview — the workflow did not validate (fix the notes above, push, and test again).";
}

// pal_regression wrote no durable artifact, so its verdict rested on reading the transcript -- the one
// gate in the lifecycle with no evidence on disk. Its outcomes map cleanly onto findings: a CAUSED
// failure is an error (this change broke it), an INHERITED one is informational (already broken at
// baseline, never the agent's to fix), and a needs-human viewport is a warning that must not read as a
// pass. A STALE baseline yields no findings at all and ok:false, because a stale run has no verdict to
// report either way.
function regressionEnvelopeProjection(source) {
    const findings = [];
    for (const item of source.caused || []) {
        findings.push({ severity: "error", rule: "regressionCaused", file: item.subject, message: item.detail });
    }
    for (const item of source.inherited || []) {
        findings.push({ severity: "info", rule: "regressionInherited", file: item.subject, message: item.detail });
    }
    for (const item of source.needs_human || []) {
        findings.push({
            severity: "warning", rule: "regressionNeedsHuman",
            file: item.page, message: (item.viewport ? item.viewport + ": " : "") + item.reason
        });
    }
    for (const note of source.notes || []) {
        findings.push({ severity: "info", rule: "regressionNote", file: null, message: note });
    }
    return {
        ok: source.ran === true && source.stale === false && source.pass === true,
        filesChecked: Array.isArray(source.pages) ? source.pages.length : null,
        findings
    };
}

// Verdict fields the standard envelope shape cannot express. They travel INSIDE the envelope rather
// than ahead of it: every other enveloped tool's message is exactly `JSON + "\n" + trailer`, and
// prepending prose would make this the one tool whose message the standard parser cannot read.
function regressionEnvelopeExtras(source) {
    return {
        summary: source.summary || null,
        stale: !!source.stale,
        mapped: source.mapped ?? null,
        current: source.current ?? null
    };
}

function seoEnvelopeProjection(source) {
    return {
        ok: source.ok,
        filesChecked: source.filesChecked,
        findings: source.findings,
        passing: source.passing,
        debug: source.debug
    };
}

function pushEnvelopeProjection(source) {
    return {
        ok: source.ok,
        filesChecked: source.filesChecked,
        cacheHits: source.cacheHits,
        cacheMisses: source.cacheMisses,
        findings: source.findings,
        debug: source.debug
    };
}

// Server note `code` per ValidationResult.java:14-17: 0 fatal (not saved), 1 error ("Pal is saved but
// cannot be run"), 2 warning, 3 info. Without a code, fall back to the push-state heuristic.
function serverNoteSeverity(note, validated) {
    if (isBenignServerNote(note)) return "info";
    const code = typeof note.code === "string" && note.code.trim() !== "" ? Number(note.code) : note.code;
    if (code === 0 || code === 1) return "error";
    if (code === 2) return "warn";
    if (code === 3) return "info";
    return validated ? "warn" : "error";
}

// Server ValidationResult carries lineNumber; local notes may use line. Only a positive finite
// number is a usable source location — -1 means "no line".
function serverNoteLine(note) {
    if (!note || typeof note !== "object") return null;
    // XML-parsed notes may carry the number as a string ("12").
    const line = Number(note.lineNumber !== undefined ? note.lineNumber : note.line);
    return Number.isInteger(line) && line > 0 ? line : null;
}

function serverFindings(notes, validated) {
    return (notes || []).map(note => {
        const finding = {
            severity: serverNoteSeverity(note, validated),
            code: note.group || "serverValidation",
            file: note.object || null,
            message: note.message || "Server validation note"
        };
        const line = serverNoteLine(note);
        if (line != null) finding.line = line;
        return finding;
    });
}

function seoEnvelopeResults(res) {
    const findings = (res.findings || []).slice();
    const passing = (res.passed || []).slice();
    for (const page of res.pages || []) {
        if (page.fetchFailed) {
            findings.push({
                severity: "error",
                rule: "pageFetch",
                file: page.page,
                message: "Page did not render (HTTP " + page.status + "). Check the route in the workflow and the pal.json entry."
            });
            continue;
        }
        for (const finding of page.findings || []) findings.push(Object.assign({}, finding, { file: page.page }));
        for (const item of page.passed || []) passing.push(Object.assign({}, item, { file: page.page }));
        findings.push(...lighthouseEnvelopeFindings(page.lighthouse, page.page));
    }
    if (!res.pages) findings.push(...lighthouseEnvelopeFindings(res.lighthouse, null));
    for (const crawler of Object.values(res.crawlerFiles || {})) {
        for (const finding of crawler.findings || []) findings.push(Object.assign({}, finding, { file: crawler.label }));
    }
    return { findings, passing };
}

// Lighthouse is advisory: failed audits become bounded WARN findings (never errors), so the
// envelope `ok` and the CLI exit code depend only on SEO errors.
const LIGHTHOUSE_ENVELOPE_MAX = 8;
function lighthouseEnvelopeFindings(lh, file) {
    if (!lh || lh.skipped) return [];
    return (lh.failed || []).slice(0, LIGHTHOUSE_ENVELOPE_MAX).map(a => {
        const at = (a.items || []).map(i => i.selector || i.url || i.snippet).filter(Boolean);
        const savings = a.savings ? " Savings: " + Object.entries(a.savings).map(([k, v]) => k + " " + v).join(", ") + "." : "";
        return { severity: "warn", rule: "lighthouse:" + a.id, file,
            message: a.title + (a.displayValue ? " (" + a.displayValue + ")" : "") + "." + savings + (at.length ? " At: " + at.join(", ") + "." : "") };
    });
}

// Compact per-page Lighthouse scores for the envelope (scores 0-100, or the skip reason).
function lighthouseEnvelopeField(res) {
    const summary = res.lighthouseSummary;
    if (!summary) return null;
    if (summary.disabled) return { skipped: true, reason: summary.reason };
    const pages = {};
    const entries = res.pages ? res.pages.filter(p => p.lighthouse).map(p => [p.page, p.lighthouse]) : (res.lighthouse ? [["landing", res.lighthouse]] : []);
    for (const [name, lh] of entries) {
        pages[name] = lh.skipped ? { skipped: true, reason: lh.reason }
            : Object.assign({}, lh.scores, { failed: (lh.failed || []).length, report: lh.report ? lh.report.html || lh.report.json : null });
    }
    return { advisory: true, lowest: summary.lowest, pages };
}

function pushVisibilityFindings(res) {
    const findings = [];
    for (const file of res.strayCreatable || []) {
        findings.push({ severity: "warn", rule: "strayCreatable", file,
            message: "File is not registered in pal.json and was not pushed." });
    }
    for (const item of res.skipped || []) {
        findings.push({ severity: "warn", rule: "pushSkipped",
            file: item.type && item.file ? item.type + "/" + item.file : item.file || null,
            message: "File was not pushed: " + (item.reason || "push guard skipped it") });
    }
    return findings;
}

function testEnvelopeFindings(res, previewMsg, verdict) {
    const findings = serverFindings(res.validation, res.validated);
    for (const item of res.messages || []) {
        if (!item || !item.message) continue;
        findings.push({ severity: res.validated ? "warn" : "error", rule: "serverMessage",
            message: (item.type ? item.type + ": " : "") + item.message });
    }
    findings.push({ severity: "info", rule: "testVerdict", message: verdict });
    findings.push({ severity: "info", rule: "previewStatus", message: previewMsg });
    return findings;
}

function datasetSaveFindings(res) {
    const save = res.saveResult || {};
    const findings = save.lint && save.lint.findings ? save.lint.findings.slice() :
        serverFindings((res.serverNotes || []).map(message => ({ group: "datasetSync", message })), false);
    if (save.refused === "drift") {
        findings.push({ severity: "error", rule: "datasetSaveDrift",
            message: "The server changed since your last pull. Run pal_pull first, or retry with force:true only to intentionally overwrite the server version." });
    } else if (["gui-lock-self", "gui-lock-other", "override-disabled", "unknown-holder", "lock"].includes(save.refused)) {
        findings.push({ severity: "error", rule: "datasetSaveLock",
            message: "The pal save is blocked by a lock. Resolve or release the lock, then run pal_sync_datasets again." });
    }
    return findings;
}

function formatPushValidationRefusal(lint) {
    return "REFUSED: the offline code check found errors that would break in PalBuilder, so nothing was pushed.\n\n" +
        formatLint(lint, { context: "pre-push" }) +
        "\n\nFix the ERROR items above and push again — each finding tells you exactly how. There is no " +
        "bypass: force:true is drift-only and cannot push past validation; these errors describe code the " +
        "server will reject or mis-render, and a passing pal_test does not clear them.";
}

// How much rendered HTML to inline in the tool result before pointing the agent at the full
// file. Enough to see structure + content without flooding a small model's context.
const PREVIEW_INLINE_CAP = 12000;
const lock = require("../core/lock");
const drift = require("../core/drift");
const { resolveServerPalByGuid } = require("../core/resolve");
const { hashWorkspace, hashPaths } = require("../core/workspaceHash");
const { diffWorkspace, describeDiff } = require("../core/localDrift");
const { snapshotWorkspace } = require("../core/snapshot");
const { compareTrees, listSnapshots } = require("../core/diff");
const baselineStore = require("../core/baseline");
const { listScopedFiles } = require("../core/workspaceHash");

// The pal record QUERY_DATASET needs (internal id + real profileId). The lock lifecycle already
// resolved it at session start, so reuse that instead of walking the whole account per query.
//
// resolve.js warns that the 64-hex ids rotate per enumeration, but reusing them here is safe:
// verified live (2026-09-02) that a record resolved at session start still answers QUERY_DATASET
// after two further full enumerations minted different ids. A later enumeration ADDS valid ids,
// it does not invalidate earlier ones for the life of the session.
// requireMarker: true for drift callers (pal_status) — the lock-free-path stub context.js
// seeds from record.palId ({id, guid, profileId} only, no lastModifiedDate) is a fine identity
// cache for dataset-query callers that never look at the marker, but trusting it for a drift
// check silently reports "in sync" (there's no marker to compare). Identity-only callers keep
// the fast path; drift callers force a real resolve when the cached entry lacks a marker.
async function resolvePalForRead(ctx, { requireMarker = false } = {}) {
    const cached = ctx.lifecycle && ctx.lifecycle.lockState && ctx.lifecycle.lockState.resolved;
    if (cached && cached.guid === ctx.record.palGuid && cached.id && cached.profileId &&
        (!requireMarker || cached.lastModifiedDate)) return cached;
    const resolved = await resolveServerPalByGuid(ctx.session, ctx.record.palGuid);
    // Prime the SAME slot lock.acquireByGuid reads (via ctx.lifecycle.lockState.resolved) so
    // whichever tool resolves the pal first — this one, or a lock-acquiring one — saves the
    // full-account walk for every other tool in the rest of the session, not just repeat calls
    // to this one helper.
    if (resolved && ctx.lifecycle) {
        ctx.lifecycle.lockState = Object.assign({}, ctx.lifecycle.lockState, { resolved });
        if (resolved.profileId && ctx.record && ctx.record.profileId !== resolved.profileId) {
            ctx.record.profileId = resolved.profileId;
            try { await ctx.persist(); } catch (e) { /* best-effort metadata upgrade */ }
        }
    }
    return resolved;
}

// Tools allowed to run before the session's freshness gate has passed: the two that resolve
// drift (pal_pull, pal_merge), the read-only report of it (pal_status), and the lock lifecycle
// tools, which don't read or write pal content.
const DRIFT_GATE_EXEMPT = new Set(["pal_status", "pal_pull", "pal_merge", "pal_lock", "pal_unlock"]);

// Hard gate: the first ctx+lock tool call each session must prove the local marker matches the
// server's before anything else runs. Per David (2026-09-16): with two people able to open the
// same pal at once (one in PalBuilder, one via Chip) and no per-file Team locking yet, a session
// resuming work must not rely on the model remembering to call pal_status/pal_pull itself — it
// skipped that step in a real session and started editing against a pal a teammate had just
// changed. Server.js calls this for every tool that builds a locked ctx; pal_status/pal_pull/
// pal_merge/pal_lock/pal_unlock are exempt so the agent always has a way to satisfy the gate.
// Cached as ctx._driftGate ("ok") once verified fresh, since ctx is the same object for the rest
// of the session — this only costs a network round trip once, not per tool call. Only applies to
// a ctx that came from a real buildContext (has .lifecycle) — a test/harness ctx built by hand
// has no session worth checking, same exclusion server.js already uses at its onActivity() call.
async function ensureFreshStart(ctx, toolName) {
    if (!ctx.lifecycle || DRIFT_GATE_EXEMPT.has(toolName) || ctx._driftGate === "ok") return null;
    let live, resolveErr = null;
    try {
        live = await resolvePalForRead(ctx, { requireMarker: true });
    } catch (e) { resolveErr = e; }
    const canVerify = !resolveErr && !!(live && live.lastModifiedDate);
    const serverNewer = canVerify && drift.serverAdvanced(ctx.record.lastModifiedDate, live.lastModifiedDate);
    if (canVerify && !serverNewer) { ctx._driftGate = "ok"; return null; }
    const reason = resolveErr ? "could not reach the server to verify (" + (resolveErr.message || resolveErr) + ")"
        : serverNewer ? "the server was saved after your last pull"
        : "the server's current state could not be verified";
    return {
        message: "REFUSED (stale-start): " + toolName + " needs a verified-fresh local copy first.\n" +
            "  reason: " + reason + "\n" +
            (canVerify ? "  your marker  : " + ctx.record.lastModifiedDate + "\n  server marker: " + live.lastModifiedDate + "\n" : "") +
            "Run pal_pull (or pal_merge if you have un-pushed local edits) before any other PalSync tool this session."
    };
}

// Refresh the record's local baseline after a pull/push: localHash (legacy combined hash) +
// fileHashes (per-file map over exactly the server-tracked paths — preserved local-only files
// must NOT enter it, or the next pull would mistake them for server-side deletes).
function refreshBaseline(record, workspaceDir, serverPaths) {
    record.localHash = hashWorkspace(workspaceDir);
    if (serverPaths) record.fileHashes = hashPaths(workspaceDir, serverPaths);
}

function nowIso() { return new Date().toISOString(); }

// Shown after a pal_pull of a repository pal: its files are NOT empty, they were just not downloaded.
const REPOSITORY_PULL_NOTE =
    "REPOSITORY PAL: only its structure came down. Its files are EMPTY PLACEHOLDERS (0 bytes) until fetched — " +
    "not empty on the server, just not downloaded; pal.json lists them all. Do not treat an empty file as empty content, " +
    "and never rewrite one from scratch. To read or edit a file, fetch it first with pal_repo_fetch (one file needs no " +
    "approval; several need the developer's instruction). Push sends only the files you edited, added or deleted. " +
    "Details: palbuilder-core/references/repository-pal.md.";

// A user may stop CHIP's automated testing mid-session (for example, when the pal's routes
// require a real application login that the agent cannot complete). Keep the switch at the MCP
// boundary, before any core tool can acquire a test lock, launch a browser, or hit the app.
// `undefined` means enabled for backward-compatible direct tool tests and older contexts.
function testingDisabledResult(ctx, toolName) {
    if (!ctx || ctx.testingEnabled !== false) return null;
    return {
        ran: false,
        skipped: true,
        testingEnabled: false,
        message: "Automated testing is OFF for this session — " + toolName + " was not run. " +
            "Call pal_testing with enabled:true to resume automated testing."
    };
}

function formatStyleStatus(status) {
    if (!status || !status.inspected) return "CSS: not inspected";
    const parts = [
        "CSS: " + status.loaded + "/" + status.linked + " linked stylesheet(s) loaded"
    ];
    if (status.inlineStyleTags) parts.push(status.inlineStyleTags + " inline <style> tag(s)");
    if (status.missingStylesheets && status.missingStylesheets.length) {
        parts.push(status.missingStylesheets.length + " missing stylesheet(s)");
    }
    if (status.failedRequests && status.failedRequests.length) {
        parts.push(status.failedRequests.length + " failed stylesheet request(s)");
    }
    if (status.error) parts.push("inspection error: " + status.error);
    if (status.likelyLoaded === false) parts.push("NOT fully loaded before screenshot");
    return parts.join("; ");
}

function formatDesignAudit(audit) {
    if (!audit || !audit.inspected) return "Design audit: not inspected" + (audit && audit.error ? " (" + audit.error + ")" : "");
    const metrics = audit.metrics || {};
    const parts = ["Design audit: " + audit.errors + " error(s), " + audit.warnings + " warning(s)"];
    if (typeof metrics.horizontalOverflow === "number") parts.push("overflow=" + metrics.horizontalOverflow + "px");
    if (typeof metrics.visibleH1s === "number") parts.push("H1s=" + metrics.visibleH1s);
    if (typeof metrics.visibleControls === "number") parts.push("controls=" + metrics.visibleControls);
    return parts.join("; ");
}

// The full browser audit and capture metadata live in work history. Keep the inline result to
// the evidence an agent acts on; successful captures previously echoed browser internals beside
// the image and made screenshot results dominate an otherwise compact tool session.
function screenshotEnvelopeProjection(res, fields = {}) {
    const style = res.styleStatus || null;
    const audit = res.designAudit || null;
    const metrics = audit && audit.metrics ? audit.metrics : {};
    const compactMetrics = {};
    for (const key of ["horizontalOverflow", "largestVerticalGap", "scrollHeight", "scrollWidth", "viewport", "visibleControls", "visibleH1s", "visibleTargets"]) {
        if (metrics[key] !== undefined) compactMetrics[key] = metrics[key];
    }
    return Object.assign({
        captured: res.captured === true,
        available: res.available !== false,
        kind: res.kind || null,
        url: res.url || null,
        viewportName: res.viewportName || null,
        viewport: res.viewport || null,
        renderError: res.renderError || null,
        styleStatus: style ? {
            inspected: !!style.inspected,
            linked: style.linked,
            loaded: style.loaded,
            likelyLoaded: style.likelyLoaded,
            inlineStyleTags: style.inlineStyleTags || 0,
            missingStylesheets: style.missingStylesheets || [],
            failedRequests: style.failedRequests || [],
            error: style.error || null
        } : null,
        designAudit: audit ? {
            inspected: !!audit.inspected,
            pass: audit.pass,
            errors: audit.errors,
            warnings: audit.warnings,
            metrics: compactMetrics,
            // The audit's severity vocabulary is "error" | "warning" (screenshot.js
            // inspectDesignQuality) — a "warn" comparison silently dropped every advisory finding.
            findings: (audit.findings || []).filter(f => f.severity === "error" || f.severity === "warning"),
            error: audit.error || null
        } : null,
        smallDims: res.smallDims || null,
        // What was asked for vs what the browser actually showed. stateVerified is true only when
        // every declared expectation was visible; null means the caller declared none, so the
        // screen is NOT proven to be the requested one.
        requestedState: res.requestedState || null,
        stateVerified: res.stateVerified === undefined ? null : res.stateVerified,
        observedState: res.observedState || null
    }, fields);
}

// A page-level visual gate is only complete after every route the agent has started reviewing has
// one clean desktop and one clean mobile capture. A later failure replaces the prior pass, so stale
// evidence can never leave the gate complete. pal_push clears this map because screenshots prove
// the last pushed version, not whatever is currently on disk.
function recordScreenshotEvidence(ctx, { route, viewportName, clean }) {
    const routeKey = route || "/";
    if (!ctx.renderViewportEvidence || Array.isArray(ctx.renderViewportEvidence)) ctx.renderViewportEvidence = {};
    if (!ctx.renderViewportEvidence[routeKey]) ctx.renderViewportEvidence[routeKey] = {};
    ctx.renderViewportEvidence[routeKey][viewportName] = clean === true;

    const incomplete = Object.keys(ctx.renderViewportEvidence).filter(key => {
        const evidence = ctx.renderViewportEvidence[key] || {};
        return evidence.desktop !== true || evidence.mobile !== true;
    });
    const complete = Object.keys(ctx.renderViewportEvidence).length > 0 && incomplete.length === 0;
    const missing = ["desktop", "mobile"].filter(v => ctx.renderViewportEvidence[routeKey][v] !== true);
    return { complete, route: routeKey, viewportName, clean: clean === true, incomplete, missing };
}

// pal_exercise step and initial-screen shapes. pal_screenshot reuses them without per-field
// descriptions (pal_exercise already advertises those) so both tools accept the same step language.
function exerciseStepSchema(doc = true) {
    const d = (schema, text) => doc ? schema.describe(text) : schema;
    return z.object({
        page: d(z.string().optional(), "WEB page path to load first."),
        action: d(z.string().optional(), "WEB workflow action invoked with query params."),
        params: d(z.record(z.union([z.string(), z.number()])).optional(), "WEB action query parameters."),
        fill: d(z.record(z.union([z.string(), z.number()])).optional(), "Input name/value pairs to fill before clicking."),
        click: d(z.string().optional(), "Exact visible text, aria-label, or CSS selector to click."),
        login: d(z.boolean().optional(), "Sign in on the platform login page the previous step reached; credentials are filled in for you and never shown."),
        as: d(z.string().optional(), "With login: test-account alias to sign in as; omit to use the developer's own account."),
        within: d(z.string().optional(), "CSS scope when click text matches multiple elements."),
        upload: d(z.string().optional(), "Workspace-relative file for the screen's c:upload widget; submitted for you."),
        download: d(z.union([z.boolean(), z.string()]).optional(), "Save the file this step's click on a c:download control downloads: true keeps the served name, a string sets the saved filename. Waits up to 30 s; returns the saved path."),
        expect: d(z.array(z.string()).optional(), "Visible strings required after this step."),
        absent: d(z.array(z.string()).optional(), "Unique visible strings forbidden after this step."),
        waitFor: d(z.object({
            timeoutMs: d(z.number().int().min(1).max(60000).optional(), "Bounded wait timeout in ms (default 15000, max 60000)."),
            intervalMs: d(z.number().int().min(100).max(60000).optional(), "Poll interval in ms (default 500, min 100).")
        }).optional(), "Bounded wait for existing expect/absent to become true; polls visible text only, never replays the mutation.")
    });
}
function exerciseInitialSchema(doc = true) {
    const d = (schema, text) => doc ? schema.describe(text) : schema;
    return z.object({
        action: d(z.string().optional(), "Console/transaction action, c:a form: name or name?key=value."),
        params: d(z.record(z.union([z.string(), z.number(), z.boolean()])).optional(), "Action params; conflicts with the action suffix are rejected."),
        page: d(z.string().optional(), "WEB route to load first."),
        expect: d(z.array(z.string()).optional(), "Visible strings proving this screen; no step runs until seen.")
    });
}

// One credential-safe identity per reviewed screen — the route key for BOTH the in-memory
// (recordScreenshotEvidence) and durable (appendToolEvidence row.route) responsive-coverage
// maps. Previously route = page || "/" so every Console action collided under "/", letting
// desktop evidence of one action and mobile evidence of another satisfy responsive coverage
// together. WEB keys on the page route; console/transaction keys on workflow kind, the
// registered workflow name (or "default"), and the normalized action name (or "entry" for the
// default entry screen). Parameter KEY names are safe to include; parameter VALUES never are —
// the raw MCP action argument ("openClientSetup?id=9") carries values, so only the pre-"?"
// action name is used.
// A step-driven capture appends its click path (">Add>Save"): the state behind the clicks is a
// separate reviewed screen, never evidence for the screen it started from. Fill values never enter.
function screenshotEvidenceIdentity({ kind, workflowName, page, action, paramKeys, clickPath } = {}) {
    const norm = (s) => String(s == null ? "" : s).trim();
    const clicks = (Array.isArray(clickPath) ? clickPath : []).map(c => ">" + norm(c).slice(0, 40)).join("");
    return (screenshotScreenIdentity(norm, { kind, workflowName, page, action, paramKeys }) + clicks).slice(0, 220);
}

function screenshotScreenIdentity(norm, { kind, workflowName, page, action, paramKeys }) {
    const actionName = norm(action).split("?")[0].trim().slice(0, 100);
    const keys = (Array.isArray(paramKeys) ? paramKeys : []).map(k => norm(k).slice(0, 40)).filter(Boolean).sort().slice(0, 20);
    const k = norm(kind).toLowerCase().slice(0, 40);
    if (k === "web" || (!k && !actionName)) {
        const p = norm(page).replace(/^\/+/, "").slice(0, 200);
        return ("page:" + (p || "/")).slice(0, 220);
    }
    return ((k || "unknown") + ":" + (norm(workflowName).slice(0, 80) || "default") + ":" +
        (actionName || "entry") + (keys.length ? "[" + keys.join(",") + "]" : "")).slice(0, 220);
}

// Print the FULL text of every server validation note (group/object: message), not just a count —
// a count hides content-affecting warnings (e.g. a page with no body tag that won't save).
function formatValidation(notes) {
    if (!notes || !notes.length) return "No validation notes.";
    const benign = [], blocking = [];
    for (const v of notes) (isBenignServerNote(v) ? benign : blocking).push(v);
    const fmt = (title, xs) => {
        const grouped = new Map();
        for (const value of xs) {
            const line = serverNoteLine(value);
            const text = (value.group || "?") + "/" + (value.object || "(general)") + ": " + value.message +
                (line != null ? " (line " + line + ")" : "");
            grouped.set(text, (grouped.get(text) || 0) + 1);
        }
        return title + " (" + xs.length + "):\n" + Array.from(grouped, ([text, count]) =>
            "   - " + text + (count > 1 ? " (×" + count + ")" : "")).join("\n") +
            (xs.length > grouped.size ? "\n" + (xs.length - grouped.size) + " duplicate note(s) grouped." : "");
    };
    const parts = [];
    if (blocking.length) parts.push(fmt("Server validation notes", blocking));
    else parts.push("No blocking server validation notes.");
    if (benign.length) parts.push(fmt("Server informational notes (non-blocking)", benign));
    return parts.join("\n");
}

function isBenignServerNote(v) {
    const group = String((v && v.group) || "");
    const object = String((v && v.object) || "");
    const msg = String((v && v.message) || "");
    if (group === "workflow" && object === "Validation" && /^vCPU:\s*\d+,\s*batchSize:\s*\d+$/i.test(msg)) return true;
    if (group === "console" && object === "" && /^Console Desktop (Image|Label) required\.?$/i.test(msg)) return true;
    return false;
}

// Token-efficient verification message: the per-string verdict, never the page body. `meta`
// carries the response facts (status, bytes) the agent still needs to trust the result.
function formatExpect(headline, meta, chk) {
    const misses = chk.results.filter(r => !r.found).length;
    const lines = [headline + " — status=" + meta.status + " size=" + meta.bytes + " bytes. " +
        (chk.pass ? "ALL " + chk.results.length + " expected string(s) found." : misses + " of " + chk.results.length + " expected string(s) MISSING.")];
    for (const r of chk.results) lines.push("   " + (r.found ? "✓ found" : "✗ MISSING") + " " + JSON.stringify(r.string) + (r.found ? "  @ " + r.matchedLine : ""));
    return lines.join("\n");
}

// Build a capped-inline + full-file-on-disk HTML result, optionally narrowed to one region by a
// simple selector. Shared by pal_fetch and pal_preview's selector/maxChars modes.
function htmlRegionResult(res, { headline, filePrefix, guid, selector, maxChars, extraLine = "", dirtyNote = "", workspaceDir, tool = "pal_fetch", feature }) {
    let body = res.html, missSel = false;
    if (selector) { const region = extractSelector(res.html, selector); if (region == null) { missSel = true; body = ""; } else body = region; }
    let filePath = null;
    let stableRef = null;
    let run = null;
    try {
        if (!missSel && workspaceDir) {
            run = createWorkHistoryRun(workspaceDir, { tool, feature: feature || headline });
            filePath = writeArtifactFile(run, selector ? "selected-markup.html" : "body.html", body, "utf8");
            writeRunMetadata(run, {
                palGuid: guid,
                status: res.status,
                contentType: res.contentType,
                title: res.title,
                bytes: res.bytes,
                selector: selector || null,
                maxChars: maxChars || null,
                artifact: filePath ? pathMod.basename(filePath) : null
            });
            writeRunNotes(run, [
                "# " + headline,
                "",
                "- Artifact: `" + (filePath ? pathMod.basename(filePath) : "not written") + "`",
                "- Status: " + res.status,
                "- Content-Type: " + res.contentType,
                selector ? "- Selector: `" + selector + "`" : null
            ]);
            // Stable agent-visible ref: content-addressed digest path, byte-identical for
            // identical bodies. The run-dir copy above stays as the human evidence trail.
            stableRef = writeContentAddressedArtifact(workspaceDir, tool, body);
        }
    } catch (e) { /* best-effort */ }
    const cap = maxChars && maxChars > 0 ? maxChars : PREVIEW_INLINE_CAP;
    const truncated = body.length > cap;
    const shown = truncated ? body.slice(0, cap) : body;
    const selNote = selector
        ? (missSel ? "\n  selector " + JSON.stringify(selector) + " matched nothing — drop it to see the full page."
                   : "\n  selector " + JSON.stringify(selector) + " -> " + body.length + " bytes extracted")
        : "";
    const safe = Object.assign({}, res); delete safe.html;
    const echoed = missSel ? null : (stableRef || filePath);
    return Object.assign(safe, {
        htmlFile: echoed,
        message: headline + " — status=" + res.status + " content-type=" + res.contentType +
            " title=" + JSON.stringify(res.title) + " size=" + res.bytes + " bytes" + extraLine + selNote + dirtyNote +
            (missSel ? "" : (echoed ? "\n  Full " + (selector ? "region" : "body") + " saved to: " + echoed : "") +
                "\n\n--- " + (selector ? "selected markup" : "served body") +
                (truncated ? " (first " + cap + " of " + body.length + " bytes — read the file for the rest)" : "") + " ---\n" + shown)
    });
}

function failureLineSummary(text, contextLines = 2) {
    const lines = String(text || "").split(/\r?\n/);
    const keep = new Set();
    for (let i = 0; i < lines.length; i++) {
        if (!/(?:error|exception|fail)/i.test(lines[i])) continue;
        for (let j = Math.max(0, i - contextLines); j <= Math.min(lines.length - 1, i + contextLines); j++) keep.add(j);
    }
    if (!keep.size) return "No error/exception/fail lines found in the rendered body.";
    const out = [];
    let previous = -2;
    for (const index of Array.from(keep).sort((a, b) => a - b)) {
        if (index > previous + 1) out.push("… omitted " + (index - previous - 1) + " non-matching line(s) …");
        out.push((index + 1) + ": " + summaryLineExcerpt(lines[index], /(?:error|exception|fail)/i));
        previous = index;
    }
    if (previous < lines.length - 1) out.push("… omitted " + (lines.length - previous - 1) + " non-matching line(s) …");
    return out.join("\n");
}

function summaryLineExcerpt(line, needle, maxChars = 500) {
    const text = String(line || "").trim();
    if (text.length <= maxChars) return text;
    const match = needle instanceof RegExp ? needle.exec(text) : null;
    const literalAt = typeof needle === "string" ? text.indexOf(needle) : -1;
    const center = match ? match.index + Math.floor(match[0].length / 2)
        : literalAt >= 0 ? literalAt + Math.floor(needle.length / 2) : 0;
    const start = Math.max(0, Math.min(text.length - maxChars, center - Math.floor(maxChars / 2)));
    return (start ? "…" : "") + text.slice(start, start + maxChars) +
        (start + maxChars < text.length ? "…" : "");
}

function addExpectContext(html, results, contextLines = 2) {
    const lines = String(html || "").split(/\r?\n/);
    return results.map(result => {
        if (!result.found) return Object.assign({}, result, { context: [] });
        const index = lines.findIndex(line => line.includes(result.string));
        const context = index < 0 ? [] : lines
            .slice(Math.max(0, index - contextLines), index + contextLines + 1)
            .map((line, offset) => ({
                line: Math.max(0, index - contextLines) + offset + 1,
                text: summaryLineExcerpt(line, line.includes(result.string) ? result.string : null, 300)
            }));
        return Object.assign({}, result, { context });
    });
}

function expectBodyBlock(html, detail) {
    if (detail !== "full") return "\n\nFailure lines:\n" + failureLineSummary(html);
    const shown = String(html || "").slice(0, PREVIEW_INLINE_CAP);
    return "\n\n--- rendered HTML" + (String(html || "").length > shown.length
        ? " (first " + PREVIEW_INLINE_CAP + " of " + String(html || "").length + " chars)" : "") + " ---\n" + shown;
}

function debugHasDiagnosticLines(text) {
    return /(?:error|exception|fail|warn)/i.test(String(text || ""));
}

function saveSummaryBody(workspaceDir, tool, feature, res) {
    let run = null;
    let filePath = null;
    let stableRef = null;
    try {
        run = createWorkHistoryRun(workspaceDir, { tool, feature });
        filePath = writeArtifactFile(run, "body.html", res.html, "utf8");
        writeRunMetadata(run, {
            status: res.status,
            title: res.title,
            bytes: res.bytes,
            artifact: filePath ? pathMod.basename(filePath) : null
        });
        writeRunNotes(run, [
            "# " + tool + " summary",
            "",
            "- Status: " + res.status,
            "- Title: " + JSON.stringify(res.title),
            "- Artifact: `" + (filePath ? pathMod.basename(filePath) : "not written") + "`"
        ]);
        // Stable agent-visible ref alongside the run-dir copy (human evidence trail).
        stableRef = writeContentAddressedArtifact(workspaceDir, tool, res.html);
    } catch (e) { /* best-effort */ }
    return { run, filePath: stableRef || filePath };
}

// How much c.debug text to inline before truncating to the TAIL (the most recent lines matter
// most when diagnosing the run that just happened).
const DEBUG_INLINE_CAP = 8000;

function debugFailed(out) {
    return !!(out && (out.pass === false || out.validated === false || out.previewed === false ||
        out.fetched === false || out.ran === false || out.emptyBody === true || out.renderError ||
        Number(out.errors) > 0 || Number(out.designAudit && out.designAudit.errors) > 0 ||
        Number(out.status) >= 400));
}

function cappedFailureDebug(text) {
    if (text.length <= DEBUG_INLINE_CAP) return { text, note: "" };
    const lines = text.split(/\r?\n/);
    const required = new Set();
    for (let i = 0; i < lines.length; i++) {
        if (/(?:error|exception|fail|warn)/i.test(lines[i])) required.add(i);
    }
    let budget = Math.max(0, DEBUG_INLINE_CAP - Array.from(required).reduce((n, i) => n + lines[i].length + 1, 0));
    for (let i = lines.length - 1; i >= 0 && budget > 0; i--) {
        if (required.has(i)) continue;
        required.add(i);
        budget -= lines[i].length + 1;
    }
    const kept = Array.from(required).sort((a, b) => a - b);
    const shown = [];
    let previous = -1;
    let omitted = 0;
    for (const index of kept) {
        if (index > previous + 1) {
            const count = index - previous - 1;
            omitted += count;
            shown.push("… omitted " + count + " line(s), none matching error/warn/fail …");
        }
        shown.push(lines[index]);
        previous = index;
    }
    if (previous < lines.length - 1) {
        const count = lines.length - previous - 1;
        omitted += count;
        shown.push("… omitted " + count + " line(s), none matching error/warn/fail …");
    }
    return { text: shown.join("\n"), note: "; omitted " + omitted + " non-diagnostic line(s)" };
}

// NOTE (2026-09-10, David): this used to auto-retrieve (and thus CONSUME) this session's own
// c.debug tier on every successful call to pal_tunnel_test/pal_preview/pal_fetch/pal_screenshot.
// David wants the agent to choose when to spend that consume-once buffer — e.g. a delayed system
// workflow, or watching the user navigate the site — not have it silently drained by whatever
// tool happened to run first. That decision now belongs solely to the explicit pal_debug tool, so
// this is a passthrough kept only so the many call sites below don't all need touching.
async function withServerDebug(ctx, out) {
    return out;
}

// High-friction override: the user must type this EXACT phrase, echoing the pal name, so it can't
// be passed casually. (Lock-Force itself is still disabled pending verification — see core/lock.)
function overridePhrase(palName) { return "OVERRIDE " + palName; }

// Build an honest, owner-aware message for a blocked lock. Never implies "probably you" unless
// teamInfo actually shows the owner is us.
function blockedMessage(blocked, info, palName) {
    if (blocked === "gui-lock-self") {
        return "This pal is locked — you have \"" + palName + "\" checked out in PalBuilder (since " + info.since + ").\n" +
            "Unlock and close it in PalBuilder, then re-run palsync.";
    }
    if (blocked === "gui-lock-other") {
        return "This pal is locked by " + info.holder + " (since " + info.since + ").\n" +
            "They must unlock and close it in PalBuilder. Overriding may DESTROY their unsaved work.";
    }
    if (blocked === "override-disabled") {
        return "Override is not enabled in this build — palsync has not verified that force-override " +
            "safely breaks a PalBuilder lock, and breaking one can destroy unsaved work.\n" +
            "Unlock and close it in PalBuilder instead. (Held by " + info.holder + " since " + info.since + ".)";
    }
    // unknown-holder
    return "This pal is locked and palsync can't determine the holder (the server did not report it).\n" +
        "Unlock and close it in PalBuilder, then re-run palsync. Overriding may destroy another user's unsaved work.";
}

// Append the typed-OVERRIDE instructions when the user hasn't confirmed yet.
function withOverrideGate(message, confirmOverride, palName) {
    if (confirmOverride === overridePhrase(palName)) return message;
    return message + "\n\nThis will NOT proceed without an explicit typed confirmation. To override, " +
        "call again with EXACTLY:\n  confirmOverride: \"" + overridePhrase(palName) + "\"";
}

// Defensive last line before durable persistence: strip query/fragment from any URL-shaped token
// and redact auth-ish values. Core exercise already sanitizes every captured event, but an
// artifact must stay credential-free even if a future path attaches unsanitized evidence. The
// secret-form redaction is the same central implementation the evidence capture uses.
function scrubEvidenceText(text) {
    return redactSecretForms(String(text == null ? "" : text)
        .replace(/https?:\/\/[^\s()"'<>]+/g, (m) => {
            try {
                const u = new URL(m);
                u.search = ""; u.hash = "";
                return u.origin + u.pathname;
            } catch (e) { return m.replace(/[?#].*$/, ""); }
        }));
}

function sanitizeEvidenceEvents(events) {
    return (events || []).map(e => Object.assign({}, e, {
        url: e.url == null ? e.url : scrubEvidenceText(e.url),
        message: e.message == null ? e.message : scrubEvidenceText(e.message)
    }));
}

// Failure/blocked browser runs persist durable, failure-only artifacts under a work-history run:
// steps.json (distinct redacted `requestedSteps` and sanitized `executionResults`), captured
// browser events, the accessibility snapshot (or screen-hints fallback), the bounded failure
// JPEG, metadata, and notes. PASS runs never write these. Returns the artifact map ({ dir,
// incomplete, steps, events, aria|hints, jpeg, metadata, notes }) or null when the workspace can't
// host a run. Every write return value is validated; failed writes are listed in `incomplete` so
// partial persistence is observable. The JPEG base64 rides the result only as far as this
// function — the handler strips it before the caller sees the result.
function persistExerciseFailure(ctx, res, steps, viewport) {
    const run = createWorkHistoryRun(ctx.workspaceDir, { tool: "pal_exercise", feature: "failure-" + (res.status || "failed") });
    if (!run) return null;
    const ev = res.evidence || {};
    const FILE_NAMES = { steps: "steps.json", events: "browser-events.json", aria: "aria-snapshot.txt",
        hints: "screen-hints.json", jpeg: "failure.jpg", metadata: "metadata.json", notes: "notes.md" };
    const artifacts = { dir: run.dir, incomplete: [] };
    const write = (key, data, encoding) => {
        const filePath = writeArtifactFile(run, FILE_NAMES[key], data, encoding);
        artifacts[key] = filePath;
        if (!filePath) artifacts.incomplete.push(FILE_NAMES[key]);
        return filePath;
    };
    // Requested steps (runId applied, auth-like fill/params values redacted) and the per-step
    // execution results are persisted as two DISTINCT arrays — the requested steps are never
    // mislabeled as the executed ones. Execution results are scrubbed too (errors/hints can carry
    // credential-bearing text).
    let requestedSteps = [], executionResults = [];
    try {
        requestedSteps = JSON.parse(scrubEvidenceText(JSON.stringify(
            redactStepValues(applyRunId(steps, res.runId)), null, 2)));
    } catch (e) { /* malformed steps — keep the empty array rather than persist garbage */ }
    try { executionResults = JSON.parse(scrubEvidenceText(JSON.stringify(res.steps || [], null, 2))); }
    catch (e) { /* malformed results — keep the empty array rather than persist garbage */ }
    write("steps", JSON.stringify({ requestedSteps, executionResults }, null, 2), "utf8");
    write("events", JSON.stringify(sanitizeEvidenceEvents(ev.events), null, 2), "utf8");
    if (ev.aria != null) write("aria", scrubEvidenceText(ev.aria) + "\n", "utf8");
    else if (ev.hints) write("hints", scrubEvidenceText(JSON.stringify(ev.hints, null, 2)), "utf8");
    if (ev.jpegBase64) write("jpeg", Buffer.from(ev.jpegBase64, "base64"));
    const notes = [
        "# pal_exercise " + String(res.status || "failed").toUpperCase(),
        "",
        res.pass === false
            ? "- Behavior failed at step " + res.failedStep + " (" + scrubEvidenceText(res.steps && res.steps[res.steps.length - 1] ? res.steps[res.steps.length - 1].label : "") + ")."
            : "- Blocked" + (res.category ? " (" + res.category + ")" : "") + ": " + (res.reason ? scrubEvidenceText(res.reason) : "unknown") + ".",
        "- " + (res.remediation || "Blocked/failed is not PASS — do not mark the pal done."),
        "- Completed steps: " + ((res.steps || []).filter(s => s.pass).map(s => "step " + s.step).join(", ") || "none"),
        "- Artifacts: " + (["steps", "events", "aria", "hints", "jpeg"].filter(k => artifacts[k]).map(k => FILE_NAMES[k]).join(", ") || "none") + ".",
        "- Inspect the artifacts (browser events, accessibility snapshot, failure screenshot) instead of probing selectors by trial and error."
    ];
    if (artifacts.incomplete.length) notes.push("- Not persisted: " + artifacts.incomplete.join(", ") + ".");
    artifacts.notes = writeRunNotes(run, notes);
    if (!artifacts.notes) artifacts.incomplete.push(FILE_NAMES.notes);
    // Inventory keyed by artifact map keys — never by file names — computed after every write so
    // the persisted list is real and complete. metadata.json is written right after and is always
    // part of the run.
    const artifactNames = ["steps", "events", "aria", "hints", "jpeg", "notes"]
        .filter(k => artifacts[k]).map(k => FILE_NAMES[k]).concat([FILE_NAMES.metadata]);
    const metadata = {
        palGuid: ctx.record.palGuid,
        palName: ctx.record.palName,
        runId: res.runId,
        status: res.status,
        category: res.category || null,
        failedStep: res.failedStep || null,
        reason: res.reason ? scrubEvidenceText(res.reason) : null,
        remediation: res.remediation ? scrubEvidenceText(res.remediation) : null,
        kind: res.kind || null,
        mode: res.mode || null,
        // Effective viewport: prefer what the runner recorded; fall back to what the handler passed.
        viewport: res.viewport == null ? (viewport || "desktop") : res.viewport,
        url: scrubEvidenceText((res.steps && res.steps.length ? res.steps[res.steps.length - 1].url : null) || null),
        evidence: {
            eventCount: (ev.events || []).length,
            aria: ev.aria == null ? null : { scope: ev.ariaScope, chars: ev.aria.length, truncated: !!ev.ariaTruncated },
            jpegKB: ev.jpegBase64 ? Math.max(1, Math.round((ev.jpegBase64.length * 3) / 4 / 1024)) : null
        },
        artifacts: artifactNames,
        incomplete: artifacts.incomplete.slice()
    };
    artifacts.metadata = writeRunMetadata(run, metadata);
    if (!artifacts.metadata) artifacts.incomplete.push(FILE_NAMES.metadata);
    return artifacts;
}

// A download produced by an exercise action (a PDF report, a CSV export) is durable evidence the
// agent must be able to read, so it is saved into ONE work-history run for that exercise call.
// Created lazily: most exercises download nothing.
function exerciseDownloadSink(ctx) {
    let run = null;
    const downloads = [];
    return (download) => {
        if (!ctx.workspaceDir) return null;
        run = run || createWorkHistoryRun(ctx.workspaceDir, { tool: "pal_exercise", feature: "download" });
        if (!run) return null;
        const filePath = writeArtifactFile(run, download.file, download.buffer);
        if (!filePath) return null;
        downloads.push({ file: pathMod.basename(filePath), bytes: download.buffer.length });
        writeRunMetadata(run, {
            palGuid: ctx.record.palGuid,
            palName: ctx.record.palName,
            downloads
        });
        return { path: filePath };
    };
}

// ---- MCP error classification (server.js sets isError from these marks) ------------------------
// Mark a result toolError ONLY when the tool could not do its operation: the REQUEST was invalid
// (bad steps/expect/workflow/dataset) or the ENVIRONMENT was unavailable (Playwright/Chromium
// missing, credentials or login session unusable). A behavioral outcome — a failed exercise, a
// render error, a compile/validation finding, a push/lock refusal — is a normal result and must
// stay unmarked. The message of a marked result must stand alone: Pi throws with only the text.
const SCREENSHOT_INVALID_BLOCKED = new Set([
    // src/core/screenshot.js request problems
    "invalid-expect", "invalid-steps", "web-action-not-allowed",
    "unknown-workflow-type", "unknown-workflow-name",
    // src/core/browserTarget.js normalizeTarget request problems
    "invalid-params", "params-require-action", "invalid-action",
    "reserved-param", "conflicting-params"
]);

function exerciseToolError(res) {
    if (!res || typeof res !== "object") return false;
    if (res.invalid === true || res.status === "invalid") return true;
    if (res.available === false) return true; // Playwright/Chromium not installed
    return res.status === "blocked" && (res.category === "credentials" || res.category === "auth");
}

function screenshotToolError(res) {
    if (!res || typeof res !== "object") return false;
    if (res.available === false) return true; // Playwright/Chromium not installed
    if (res.status === "blocked" && res.category === "auth") return true; // login session unusable
    return res.captured !== true && SCREENSHOT_INVALID_BLOCKED.has(res.blocked);
}

function datasetQueryToolError(result) {
    if (!result || result.ok !== false) return false;
    return result.error === "dataset is required" || /^REFUSED: /.test(result.error || "");
}

const TOOLS = [
    {
        name: "pal_status",
        description: "Report whether the server is newer than your last pull, and who holds the lock (read-only).",
        inputShape: {},
        async run(ctx) {
            // Reuses the session's already-resolved pal identity instead of a fresh full-account
            // walk (see resolvePalForRead) — this was previously calling resolveServerPalByGuid
            // directly, which is exactly what made a single "get status" do hundreds of requests.
            const live = await resolvePalForRead(ctx, { requireMarker: true });
            const canVerify = !!(live && live.lastModifiedDate);
            const serverNewer = canVerify ? drift.serverAdvanced(ctx.record.lastModifiedDate, live.lastModifiedDate) : false;
            // read-only — no lock attempt; reuse the resolve above instead of a second account walk
            const st = await lock.statusByGuid(ctx.session, ctx.record.palGuid, { resolved: live });
            let lockMsg;
            if (!st.locked) lockMsg = "not locked";
            else if (st.kind === "gui") lockMsg = (st.byUs ? "checked out by you in PalBuilder" : "locked by " + st.holder) + " since " + st.since;
            else lockMsg = "held by this palsync session";
            // Both directions: server-vs-last-pull (above) AND disk-vs-last-pull (below).
            const d = diffWorkspace(ctx.record, ctx.workspaceDir);
            // noBaseline = the record holds no per-file hashes at all, so there is nothing to compare
            // the disk against: that is "unknown", never "clean".
            const localKnown = !d.noBaseline;
            const storedKnown = ctx.record.lastModifiedDate != null;
            const localMsg = d.noBaseline
                ? "Local: UNKNOWN — this workspace has no recorded pull baseline, so un-pushed edits cannot be detected. Do not read this as \"no changes\". pal_pull will ask before overwriting; pal_status never compares file contents with the server."
                : (d.dirty || d.added.length)
                    ? "Local: UN-PUSHED changes on disk —\n" + describeDiff(d)
                    : "Local: no un-pushed changes.";
            const driftMsg = !canVerify
                ? "CANNOT VERIFY against server — no server marker available. Do not treat this as in sync; retry pal_status, and tell the user if it persists (pal_push still runs its own drift check).\n"
                : !storedKnown
                    ? "CANNOT VERIFY — no pull marker is recorded for this workspace, so there is no way to tell whether the server moved since your last pull. Do not treat this as in sync.\n"
                    : (serverNewer ? "Server IS NEWER than your last pull — run pal_pull before pushing.\n" : "In sync with your last pull.\n");
            const message =
                "Pal: " + ctx.record.palName + " (" + ctx.record.palGuid + ")\n" +
                driftMsg +
                "  your marker  : " + (storedKnown ? ctx.record.lastModifiedDate : "(none recorded)") + "\n" +
                "  server marker: " + (canVerify ? live.lastModifiedDate : "(unknown)") + "\n" +
                localMsg + "\n" +
                "Lock: " + lockMsg;
            return { message, serverNewer, canVerify, storedMarker: storedKnown ? ctx.record.lastModifiedDate : null, liveMarker: canVerify ? live.lastModifiedDate : null,
                     localChanges: { known: localKnown, dirty: d.dirty, changed: d.changed, added: d.added, deleted: d.deleted }, lock: st };
        }
    },
    {
        name: "pal_diff",
        description: "Read-only compare of tracked files with the server (default), a pre-pull snapshot, or the last-pull baseline; path shows one file's line changes. Never writes or locks.",
        // Authenticated but lockless, like dataset reads: it only needs a session (server mode), and
        // — being how you DECIDE whether to pull — it must stay outside the stale-start gate.
        needsLock: false,
        inputShape: {
            against: z.enum(["server", "snapshot", "baseline"]).optional(),
            snapshot: z.string().optional().describe("Snapshot folder name (default newest)."),
            path: z.string().optional().describe("Workspace-relative file for line changes.")
        },
        async run(ctx, { against = "server", snapshot, path: file } = {}) {
            const ws = ctx.workspaceDir;
            let refDir, label, textOnly = false, tmp = null, marker = null;
            try {
                if (against === "snapshot") {
                    const names = listSnapshots(ws);
                    const name = snapshot || names[0];
                    if (!name || names.indexOf(name) === -1) {
                        return { ok: false, message: snapshot ? "No snapshot named " + snapshot + " (have: " + (names.join(", ") || "none") + ")."
                            : "No snapshot exists. pal_pull with snapshot:true makes one before pulling." };
                    }
                    refDir = pathMod.join(ws, ".palsync", "snapshots", name);
                    label = "snapshot " + name;
                } else if (against === "baseline") {
                    if (!baselineStore.exists(ws)) {
                        return { ok: false, message: "No last-pull baseline is stored for this workspace, so there is nothing to compare against. Use against:\"server\", or pal_pull once to record one." };
                    }
                    refDir = pathMod.join(ws, baselineStore.BASELINE_DIR);
                    label = "the last-pull baseline";
                    textOnly = true;
                } else {
                    const live = await resolvePalForRead(ctx, { requireMarker: true });
                    if (!live) return { ok: false, message: "Could not resolve this pal on the server, so it cannot be compared." };
                    tmp = fs.mkdtempSync(pathMod.join(require("os").tmpdir(), "palsync-diff-"));
                    const res = await pull(ctx.session, ctx.record.palGuid, tmp, { baseline: null, resolved: live });
                    marker = res.resolved.lastModifiedDate || null;
                    refDir = tmp;
                    label = "the server" + (marker ? " (marker " + marker + ")" : "");
                }
                const cmp = compareTrees(ws, refDir, { textOnly, file: file ? file.replace(/\\/g, "/") : null });
                const total = cmp.changed.length + cmp.localOnly.length + cmp.referenceOnly.length;
                const list = (title, arr) => arr.length ? "\n" + title + " (" + arr.length + "): " + arr.slice(0, 25).join(", ") + (arr.length > 25 ? ", … +" + (arr.length - 25) + " more" : "") : "";
                let message = total === 0
                    ? "No differences: all " + cmp.identical + " tracked files match " + label + "."
                    : cmp.identical + " tracked files match " + label + "; " + total + " differ." +
                      list("Differ", cmp.changed) + list("Only on disk", cmp.localOnly) + list("Only in " + (against === "server" ? "the server" : "the reference"), cmp.referenceOnly);
                if (textOnly) message += "\n(Text files and pal.json only" + (cmp.skippedBinary ? "; " + cmp.skippedBinary + " binary files not compared" : "") + ".)";
                const fd = cmp.fileDiff;
                if (fd) {
                    if (fd.binary) message += "\n" + fd.rel + ": binary file — compared by bytes only.";
                    else if (fd.note) message += "\n" + fd.rel + ": " + fd.note + ".";
                    else if (fd.tooLarge) message += "\n" + fd.rel + ": too large for a line diff.";
                    else if (!fd.hunks.length) message += "\n" + fd.rel + ": identical.";
                    else {
                        const lines = [];
                        for (const h of fd.hunks.slice(0, 12)) {
                            lines.push("@@ line " + h.line + " @@");
                            for (const l of h.ref.slice(0, 8)) lines.push("- " + l.slice(0, 200));
                            for (const l of h.local.slice(0, 8)) lines.push("+ " + l.slice(0, 200));
                        }
                        message += "\n" + fd.rel + " ('-' = " + (against === "server" ? "server" : "reference") + ", '+' = on disk)" +
                            (fd.hunks.length > 12 ? " — first 12 of " + fd.hunks.length + " hunks" : "") + ":\n" + lines.join("\n");
                    }
                }
                return { ok: true, against, reference: label, serverMarker: marker, identical: cmp.identical,
                    changed: cmp.changed.slice(0, 200), localOnly: cmp.localOnly.slice(0, 200), referenceOnly: cmp.referenceOnly.slice(0, 200),
                    total, skippedBinary: cmp.skippedBinary, message };
            } finally {
                if (tmp) { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* best-effort scratch cleanup */ } }
            }
        }
    },
    {
        name: "pal_validate",
        description: "Offline-check the whole workspace for restricted workflow JS, c:/XHTML markup, and cross-file contract violations. Returns each finding's location, severity, and fix. Run before finishing. pal_push gates changed files and narrow workspace contracts only.",
        // Fully offline + read-only: validateWorkspace lints local files (fs/acorn only — no
        // CloudPiston call, no lock). Opt out of the ctx/login/lock lifecycle. The lifecycle guard
        // below already no-ops when ctx has no lifecycle, so the bare { workspaceDir } ctx is safe.
        needsCtx: false,
        inputShape: diagnosticInputShape,
        async run(ctx, args = {}) {
            const lint = validateWorkspace(ctx.workspaceDir);
            if (ctx.lifecycle) ctx.lifecycle.onActivity();
            const source = Object.assign({ ok: lint.errors === 0, cacheHits: null, cacheMisses: null }, lint);
            return Object.assign({ ran: true }, lint, envelopeFields(ctx.workspaceDir, "pal_validate", source, args));
        }
    },
    {
        name: "pal_testing",
        description: "Toggle CHIP runtime/self-tests for this session. false skips pal_test/preview/fetch/screenshot/exercise/regression/SEO/tunnel; true resumes. pal_validate and push validation stay on. Resets at session end.",
        inputShape: {
            enabled: z.boolean().optional().describe("false stops automated runtime/self-tests now; true resumes them. Omit to report the current setting.")
        },
        async run(ctx, { enabled } = {}) {
            if (typeof enabled === "boolean") ctx.testingEnabled = enabled;
            const active = ctx.testingEnabled !== false;
            return {
                enabled: active,
                message: active
                    ? "Automated testing is ON for this session."
                    : "Automated testing is OFF for this session. Runtime/self-test tools will be skipped until you call pal_testing with enabled:true. Offline pal_validate and push validation remain enabled."
            };
        }
    },
    {
        name: "pal_test",
        description: "Compile a workflow on the server and return validation notes. \"Test console/transaction/web\" = workflow:\"console\"/\"transaction\"/\"web\"; omit only to auto-detect. This does not render the pal; use pal_screenshot or pal_exercise for agent-visible verification. preview:true opens a credential-bearing URL only for human review; the URL is never returned.",
        inputShape: Object.assign({
            workflow: z.enum(["console", "console-system", "web", "transaction"]).optional(),
            workflowName: z.string().optional(),
            preview: z.boolean().optional()
        }, diagnosticInputShape),
        async run(ctx, args = {}) {
            const { workflow, workflowName, preview = false } = args;
            const disabled = testingDisabledResult(ctx, "pal_test");
            if (disabled) return disabled;
            const res = await runTest(ctx.session, ctx.record.palGuid, { kind: workflow, workflowName });
            if (ctx.lifecycle) ctx.lifecycle.onActivity(); // pal_test takes the lock — re-arm idle
            if (!res.ran) {
                if (res.blocked === "no-testable-workflow") {
                    return { ran: false, message: "No runnable workflow to test on this pal (need a console/web/transaction workflow)." };
                }
                if (res.blocked === "no-lock" || /lock/.test(res.blocked || "")) {
                    return { ran: false, message: "Couldn't acquire the lock to test (" + res.blocked + (res.holder ? ", held by " + res.holder : "") + ")." +
                        " Ask the user to release it (a PalBuilder checkout is released in PalBuilder); do not retry until then." };
                }
                return { ran: false, message: "Test could not run (" + (res.blocked || "unknown") + ")." };
            }
            // Open the live preview locally if it validated — the URL carries the credential, so
            // it is NEVER put in the tool result. The agent only learns that it opened.
            let previewMsg = testPreviewStatus(res, preview);
            if (previewMsg == null) {
                const opened = await openUrl(res._previewUrl);
                previewMsg = opened.opened
                    ? "Live preview opened in your browser" + (res.kind === "console" ? " (the console pal renders inside the CloudPiston console shell)." : ".")
                    : "Live preview URL is ready but the browser couldn't be opened automatically (" + opened.reason + ") — it carries your credentials, so it isn't shown here; re-run on a desktop session.";
            }
            const verdict = res.validated
                ? "✅ " + res.kind + " workflow VALIDATED on the server. (Compile-only: this does NOT clear " +
                  "pal_validate errors — those describe code that mis-renders or dies at runtime after a clean compile.)"
                : "❌ " + res.kind + " workflow did NOT validate.";
            // Strip credential-bearing fields before returning or persisting — defense in depth.
            const safe = safeTestResult(res);
            const source = Object.assign({}, safe, {
                ok: !!safe.validated,
                filesChecked: null,
                findings: testEnvelopeFindings(safe, previewMsg, verdict),
                debug: safe.serverDebug || null
            });
            const projection = testEnvelopeProjection(source);
            return Object.assign(testActionFields(safe),
                envelopeFields(ctx.workspaceDir, "pal_test", source, args, projection));
        }
    },
    {
        name: "pal_tunnel_test",
        description: "Call the last-pushed tunnel workflow and return its JSON response. askedUser:true is required and attests that action, workflow, and payload came from the user; never invent them. Credentials stay internal. An empty response indicates a likely runtime exception. Push first. The .tunnel project folder holds payload files and saved responses.",
        inputShape: {
            action: z.string().optional().describe("Value returned by request.getAction(); omitted means null."),
            payload: z.record(z.string(), z.any()).optional().describe("Top-level payload values; nested objects do not survive the wire."),
            payloadFile: z.string().optional().describe("JSON payload file; a bare name is read from .tunnel. Alternative to payload."),
            workflow: z.string().optional().describe("Tunnel workflow name; default is the registered tunnel workflow."),
            outFile: z.string().optional().describe("Save a successful response to .tunnel/<outFile> instead of printing it; report only the saved name, size and top-level keys, never the contents unless the user asks. If the user just says to save it, choose a descriptive name. Errors are never saved."),
            askedUser: z.boolean().optional().describe("Required: values came from the user, not the agent.")
        },
        async run(ctx, { action, payload, payloadFile, workflow, outFile, askedUser } = {}) {
            const disabled = testingDisabledResult(ctx, "pal_tunnel_test");
            if (disabled) return disabled;
            // Local enumeration (last-pulled pal.json) — for name matching and for listing options.
            const { tunnels, defaultTunnel } = listTunnelWorkflows(ctx.workspaceDir);
            if (ctx.lifecycle) ctx.lifecycle.onActivity();
            const listLine = tunnels.length
                ? "Tunnel workflows on this pal: " + tunnels.map(t => t + (t === defaultTunnel ? " (default)" : "")).join(", ")
                : "No tunnel workflows (workflowType 15) found in the local pal.json — pal_pull to refresh, or create one.";
            // Interview gate: the developer chooses the action/workflow/payload — the agent must not.
            // UNCONDITIONAL on askedUser (an attestation the values came from the user): the first
            // version exempted calls that carried an explicit action, and agents simply invented one
            // ("test") and sailed through without ever asking. Enforced here, in the response the
            // agent reads every call, because description-only guidance gets skipped.
            if (!askedUser) {
                const supplied = [];
                if (action !== undefined) supplied.push("action:" + JSON.stringify(action));
                if (workflow) supplied.push("workflow:" + JSON.stringify(workflow));
                if (payload !== undefined || payloadFile) supplied.push(payloadFile ? "payloadFile:" + JSON.stringify(payloadFile) : "a payload");
                const inventedNote = supplied.length
                    ? "\nYou passed " + supplied.join(", ") + " — if the user did not give you these values, they are INVENTED; discard them and ask.\n"
                    : "\n";
                return { ran: false, refused: "interview-needed", tunnelWorkflows: tunnels, defaultTunnel,
                    message: "NOT RUN — this call must carry askedUser:true, attesting the values came from the user." + inventedNote +
                        "Ask the user (do not answer for them):\n" +
                        "  1. ACTION — which action string should the workflow receive? (optional — may be none)\n" +
                        "  2. WORKFLOW — " + listLine + "\n" +
                        "  3. PAYLOAD — one of: (a) no payload, (b) they type/paste JSON, (c) a path to a .json file (payloadFile).\n" +
                        "Then call again with their answers plus askedUser:true. If the user's original message already answered a question (e.g. \"test tunnel xyz with action getOrders\"), you may skip asking that one." };
            }
            let resolvedWorkflow ; // undefined => server runs the registered default
            if (workflow) {
                const matched = matchTunnelWorkflow(workflow, tunnels);
                if (!matched && tunnels.length) {
                    return { ran: false, refused: "unknown-workflow", tunnelWorkflows: tunnels, defaultTunnel,
                        message: "REFUSED: " + JSON.stringify(workflow) + " does not match a tunnel workflow in pal.json.\n" + listLine };
                }
                resolvedWorkflow = matched || workflow; // pass through unmatched — the local list may be stale/empty
            }
            if (payloadFile && payload) {
                return { ran: false, refused: "payload-conflict", message: "REFUSED: pass payload OR payloadFile, not both." };
            }
            if (outFile !== undefined) {
                // Fail before any network call so a bad name doesn't cost a tunnel run.
                const named = validateOutFileName(outFile);
                if (!named.ok) return { ran: false, refused: "out-file", message: "REFUSED: " + named.reason + "." };
            }
            if (payloadFile) {
                const p = resolvePayloadPath(ctx.workspaceDir, payloadFile);
                let text;
                try { text = fs.readFileSync(p, "utf8"); }
                catch (e) { return { ran: false, refused: "payload-file", message: "REFUSED: could not read payload file " + p + ": " + e.message }; }
                try { JSON.parse(text); }
                catch (e) { return { ran: false, refused: "payload-file", message: "REFUSED: " + p + " is not valid JSON: " + e.message }; }
                payload = text; // pre-validated string rides the wire as-is
            }
            const res = await runTunnelAction(ctx.session, ctx.record.palGuid, { action, payload, workflow: resolvedWorkflow, creds: ctx.tunnelCreds });
            // Cache the session's tunnel credentials (short-lived — runTunnelAction re-mints on 401).
            if (res.creds) { ctx.tunnelCreds = res.creds; }
            const safe = Object.assign({}, res, { tunnelWorkflows: tunnels, defaultTunnel }); delete safe.creds; // never hand credentials to the agent
            if (!res.ran) {
                return Object.assign(safe, { message: "Tunnel call did not run (" + (res.refused || "unknown") + "): " + res.reason });
            }
            const headline = "Tunnel workflow responded — workflow=" + (resolvedWorkflow || (defaultTunnel ? defaultTunnel + " (default)" : "(server default)")) +
                " action=" + (action ? JSON.stringify(action) : "(none)") + " status=" + res.status +
                (res.refreshedCredentials ? " (fresh tunnel credentials minted)" : "");
            if (res.emptyBody) {
                // The c.debug trail is the best evidence for WHERE the workflow died — attach it.
                return withServerDebug(ctx, Object.assign(safe, {
                    message: headline + "\n\n⚠ EMPTY response body. For a tunnel workflow this almost always means the workflow " +
                        "THREW at runtime (the server swallows the error and returns nothing) — or it returned an empty payload. " +
                        "Check the workflow for a bad method call / null deref on this action, push, and test again."
                }));
            }
            if (outFile !== undefined && !res.parseError) {
                const saved = saveTunnelResponse(ctx.workspaceDir, outFile, res.raw, res.response);
                if (!saved.saved) {
                    return withServerDebug(ctx, Object.assign(safe, { savedTo: null,
                        message: headline + "\n\nNOT SAVED: " + saved.reason + "." }));
                }
                // The body stays on disk for local analysis — only its shape goes to the console.
                delete safe.raw; delete safe.response;
                return withServerDebug(ctx, Object.assign(safe, {
                    savedTo: saved.relPath, savedPath: saved.path, savedBytes: saved.bytes, topLevelKeys: saved.shape.topLevelKeys,
                    message: headline + "\n\n" + formatSavedSummary(saved)
                }));
            }
            const shown = res.raw.length > PREVIEW_INLINE_CAP ? res.raw.slice(0, PREVIEW_INLINE_CAP) : res.raw;
            return withServerDebug(ctx, Object.assign(safe, {
                message: (outFile !== undefined ? "NOT SAVED: the response was not valid JSON, so it was treated as an error.\n" : "") + headline +
                    (res.parseError ? "\n⚠ Response was not valid JSON (" + res.parseError + ") — raw body below." : "") +
                    "\n\n--- response " + (res.parseError ? "body" : "JSON") +
                    (res.raw.length > shown.length ? " (first " + PREVIEW_INLINE_CAP + " of " + res.raw.length + " chars)" : "") +
                    " ---\n" + shown
            }));
        }
    },
    {
        name: "pal_debug",
        description: "Read and clear your Chip session's server c.debug output (only your copy; the human's PalBuilder view is unaffected). Nothing attaches it automatically: call it when you want it (after a run you are diagnosing, a delayed system workflow, or watching a user navigate), not after every run.",
        inputShape: {},
        async run(ctx) {
            const dbg = await retrieveServerDebug(ctx.session, ctx.record.palGuid, { palId: ctx.debugPalId });
            if (ctx.lifecycle) ctx.lifecycle.onActivity();
            if (dbg.palId) ctx.debugPalId = dbg.palId;
            if (!dbg.retrieved) return Object.assign(dbg, { message: "Could not retrieve server debug: " + dbg.reason });
            if (dbg.empty) {
                return Object.assign(dbg, { message: "Server debug buffer is EMPTY (your own Chip-session tier). Either the workflow hasn't executed since your last pal_debug call, or it doesn't call c.debug()." });
            }
            const truncated = dbg.text.length > DEBUG_INLINE_CAP;
            const shown = truncated ? dbg.text.slice(-DEBUG_INLINE_CAP) : dbg.text;
            return Object.assign(dbg, {
                message: "Server debug output (buffer now cleared for your Chip session only" + (truncated ? "; LAST " + DEBUG_INLINE_CAP + " of " + dbg.text.length + " chars" : "") + "):\n" + shown
            });
        }
    },
    {
        name: "pal_preview",
        description: "Inspect the last-pushed render. CONSOLE/transaction: open:true opens a browser only for human review. Push first.",
        inputShape: {
            workflow: z.enum(["console", "web", "transaction"]).optional(),
            detail: z.enum(["summary", "full"]).optional().describe("summary (default) returns metadata and failure context; full includes capped HTML."),
            expect: z.array(z.string()).optional().describe("Required strings; returns found/missing verdicts without HTML."),
            selector: z.string().optional().describe("Simple tag, class, or id region selector."),
            maxChars: z.number().optional().describe("Maximum returned markup characters."),
            open: z.boolean().optional().describe("Open console/transaction preview for human review.")
        },
        async run(ctx, { workflow, detail = "summary", expect, selector, maxChars, open = false } = {}) {
            const disabled = testingDisabledResult(ctx, "pal_preview");
            if (disabled) return disabled;
            const res = await runPreview(ctx.session, ctx.record.palGuid, ctx.record, ctx.workspaceDir, { workflow });
            if (ctx.lifecycle) ctx.lifecycle.onActivity(); // preview takes the lock — re-arm idle
            const dirtyNote = res.dirty
                ? "\n⚠ You have un-pushed local changes (" + (res.dirtyFiles || []).join(", ") + "). This preview shows the LAST PUSHED version, NOT your current edits — run pal_push, then pal_preview again to see them."
                : "";
            if (!res.previewed) {
                if (res.validated === false) {
                    return Object.assign(res, { message: "Cannot preview — the pal did not validate on the server:\n" + formatValidation(res.validation) + "\n" + res.reason + dirtyNote });
                }
                return Object.assign(res, { message: "Cannot preview: " + res.reason + dirtyNote });
            }
            if (res.kind === "web" && res.agentVisible) {
                // HTML proves server rendering and copy, not responsive visual quality. The
                // desktop/mobile screenshot gate remains outstanding.
                // Token-efficient default: verify expected strings, never return the page body.
                if (expect && expect.length) {
                    const chk = checkExpect(res.html, expect);
                    const saved = saveSummaryBody(ctx.workspaceDir, "pal_preview", "preview-expect", res);
                    const safe = Object.assign({}, res); delete safe.html;
                    const results = addExpectContext(res.html, chk.results);
                    return withServerDebug(ctx, Object.assign(safe, { pass: chk.pass, results, htmlFile: saved.filePath,
                        message: formatExpect("WEB preview (" + res.url + ")", { status: res.status, bytes: res.bytes }, chk) +
                            "\n  title=" + JSON.stringify(res.title) + dirtyNote +
                            (saved.filePath ? "\n  Full body saved to: " + saved.filePath : "") +
                            expectBodyBlock(res.html, detail) }));
                }
                // Narrowed markup: one region and/or a char cap when the agent genuinely needs HTML.
                if (selector || maxChars) {
                    return withServerDebug(ctx, htmlRegionResult(res, {
                        headline: "WEB preview rendered",
                        filePrefix: "palsync-preview-",
                        guid: ctx.record.palGuid,
                        selector,
                        maxChars,
                        dirtyNote,
                        workspaceDir: ctx.workspaceDir,
                        tool: "pal_preview",
                        feature: "preview-" + (workflow || res.kind || "web")
                    }));
                }
                // Save the full HTML to a file the agent can Read, and inline a capped slice.
                let filePath = null;
                let stableRef = null;
                let run = null;
                try {
                    run = createWorkHistoryRun(ctx.workspaceDir, { tool: "pal_preview", feature: "preview-" + (workflow || res.kind || "web") });
                    filePath = writeArtifactFile(run, "rendered.html", res.html, "utf8");
                    writeRunMetadata(run, {
                        palGuid: ctx.record.palGuid,
                        palName: ctx.record.palName,
                        url: res.url,
                        status: res.status,
                        contentType: res.contentType,
                        title: res.title,
                        bytes: res.bytes,
                        dirty: !!res.dirty,
                        dirtyFiles: res.dirtyFiles || [],
                        artifact: filePath ? pathMod.basename(filePath) : null
                    });
                    writeRunNotes(run, [
                        "# pal_preview",
                        "",
                        "- URL: " + res.url,
                        "- Status: " + res.status,
                        "- Size: " + res.bytes + " bytes",
                        "- Artifact: `" + (filePath ? pathMod.basename(filePath) : "not written") + "`"
                    ]);
                    // Stable agent-visible ref alongside the run-dir copy (human evidence trail).
                    stableRef = writeContentAddressedArtifact(ctx.workspaceDir, "pal_preview", res.html);
                } catch (e) { /* best-effort */ }
                const full = detail === "full";
                const truncated = full && res.html.length > PREVIEW_INLINE_CAP;
                const shown = full
                    ? (truncated ? res.html.slice(0, PREVIEW_INLINE_CAP) : res.html)
                    : failureLineSummary(res.html);
                const safe = Object.assign({}, res); delete safe.html; // don't double-include in structured result
                const echoedPreview = stableRef || filePath;
                return withServerDebug(ctx, Object.assign(safe, {
                    htmlFile: echoedPreview,
                    message: "WEB preview rendered — this is your pal's actual server-rendered HTML output.\n" +
                        "  url=" + res.url + "  content-type=" + res.contentType + "  title=" + JSON.stringify(res.title) + "  size=" + res.bytes + " bytes" + dirtyNote +
                        (echoedPreview ? "\n  Full HTML saved to: " + echoedPreview + " (Read it to inspect the whole page)." : "") +
                        "\n\n--- " + (full ? "rendered HTML" : "summary (failure lines with 2 lines of context)") +
                        (truncated ? " (first " + PREVIEW_INLINE_CAP + " of " + res.bytes + " bytes — read the file for the rest)" : "") + " ---\n" + shown
                }));
            }
            // console/transaction — optionally open in the user's browser; the agent cannot see it.
            let opened = { opened: false };
            if (res._previewUrl && open) opened = await openUrl(res._previewUrl);
            const safe = Object.assign({}, res); delete safe._previewUrl;
            const openMsg = open
                ? (opened.opened ? "Opened the preview in the user's browser. " : "Could not open a browser automatically (" + opened.reason + "). ")
                : "Preview available but NOT opened (auto-mode default). For human review, call pal_preview with open:true. ";
            return Object.assign(safe, {
                message: openMsg + res.reason + dirtyNote +
                    "\n⚠ You did NOT see this render. Do not report what the page shows, whether a save/click/flow" +
                    " succeeded, or any specific data as observed fact — you have no evidence of it. Use" +
                    " pal_screenshot to actually see a console/transaction render, or ask the user."
            });
        }
    },
    {
        name: "pal_fetch",
        description: "Verify one last-pushed WEB page renders. A successful push does not prove render. path is site-root-relative.",
        inputShape: {
            path: z.string().describe("Site-root-relative page path."),
            detail: z.enum(["summary", "full"]).optional().describe("summary (default) returns metadata and failure context; full includes capped HTML."),
            expect: z.array(z.string()).optional().describe("Required strings; returns found/missing verdicts without HTML."),
            selector: z.string().optional().describe("Simple tag, class, or id region selector."),
            maxChars: z.number().optional().describe("Maximum returned markup characters.")
        },
        async run(ctx, { path, detail = "summary", expect, selector, maxChars } = {}) {
            const disabled = testingDisabledResult(ctx, "pal_fetch");
            if (disabled) return disabled;
            const res = await fetchPagePath(ctx.session, ctx.record.palGuid, path);
            if (ctx.lifecycle) ctx.lifecycle.onActivity();
            if (!res.fetched) {
                return Object.assign(res, { message: "Could not fetch \"" + path + "\": " + res.reason + (res.validation ? "\n" + formatValidation(res.validation) : "") });
            }
            // A fetched body proves routing/content, not responsive visual quality. Only audited
            // desktop/mobile screenshots satisfy the visual gate.
            // Token-efficient default: verify expected strings, never return the page body.
            if (expect && expect.length) {
                const chk = checkExpect(res.html, expect);
                const saved = saveSummaryBody(ctx.workspaceDir, "pal_fetch", "fetch-expect-" + path, res);
                const safe = Object.assign({}, res); delete safe.html;
                const results = addExpectContext(res.html, chk.results);
                return withServerDebug(ctx, Object.assign(safe, { pass: chk.pass, results, htmlFile: saved.filePath,
                    message: formatExpect("Fetched " + path, { status: res.status, bytes: res.bytes }, chk) +
                        "\n  title=" + JSON.stringify(res.title) +
                        (saved.filePath ? "\n  Full body saved to: " + saved.filePath : "") +
                        expectBodyBlock(res.html, detail) }));
            }
            if (selector || maxChars) {
                return withServerDebug(ctx, htmlRegionResult(res, {
                    headline: "Fetched " + path,
                    filePrefix: "palsync-fetch-",
                    guid: ctx.record.palGuid,
                    selector,
                    maxChars,
                    workspaceDir: ctx.workspaceDir,
                    tool: "pal_fetch",
                    feature: "fetch-" + path
                }));
            }
            let filePath = null;
            let stableRef = null;
            let run = null;
            try {
                run = createWorkHistoryRun(ctx.workspaceDir, { tool: "pal_fetch", feature: "fetch-" + path });
                filePath = writeArtifactFile(run, "body.html", res.html, "utf8");
                writeRunMetadata(run, {
                    palGuid: ctx.record.palGuid,
                    palName: ctx.record.palName,
                    path,
                    url: res.url,
                    status: res.status,
                    contentType: res.contentType,
                    title: res.title,
                    bytes: res.bytes,
                    artifact: filePath ? pathMod.basename(filePath) : null
                });
                writeRunNotes(run, [
                    "# pal_fetch",
                    "",
                    "- Path: `" + path + "`",
                    "- URL: " + res.url,
                    "- Status: " + res.status,
                    "- Size: " + res.bytes + " bytes",
                    "- Artifact: `" + (filePath ? pathMod.basename(filePath) : "not written") + "`"
                ]);
                // Stable agent-visible ref alongside the run-dir copy (human evidence trail).
                stableRef = writeContentAddressedArtifact(ctx.workspaceDir, "pal_fetch", res.html);
            } catch (e) { /* best-effort */ }
            const full = detail === "full";
            const truncated = full && res.html.length > PREVIEW_INLINE_CAP;
            const shown = full
                ? (truncated ? res.html.slice(0, PREVIEW_INLINE_CAP) : res.html)
                : failureLineSummary(res.html);
            const safe = Object.assign({}, res); delete safe.html;
            const echoedFetch = stableRef || filePath;
            return withServerDebug(ctx, Object.assign(safe, {
                htmlFile: echoedFetch,
                message: "Fetched " + path + " — status=" + res.status + " content-type=" + res.contentType +
                    " title=" + JSON.stringify(res.title) + " size=" + res.bytes + " bytes" +
                    (echoedFetch ? "\n  Full body saved to: " + echoedFetch : "") +
                    "\n\n--- " + (full ? "served body" : "summary (failure lines with 2 lines of context)") +
                    (truncated ? " (first " + PREVIEW_INLINE_CAP + " bytes — read the file for the rest)" : "") + " ---\n" + shown
            }));
        }
    },
    {
        name: "pal_screenshot",
        description: "Render the last-pushed pal, detect runtime errors, and return a browser-computed designAudit. Capture desktop and mobile; require zero audit errors and inspect pixels. imageless:true returns only the audit. Missing browser/auth is unavailable, never a pass. console/transaction action+params render that action's state before capture.",
        inputShape: {
            page: z.string().optional().describe("WEB page path; default is home."),
            feature: z.string().optional().describe("Work-history feature label."),
            viewport: z.enum(["desktop", "mobile"]).optional().describe("desktop (default) or mobile."),
            fullPage: z.boolean().optional().describe("Capture the full scroll height."),
            imageless: z.boolean().optional().describe("Return designAudit without image data."),
            workflow: z.enum(["console", "web", "transaction"]).optional().describe("Explicit workflow type — overrides auto-detection."),
            workflowName: z.string().optional().describe("Registered workflow name (file extension optional); overrides auto-detection."),
            action: z.string().optional().describe("Console/transaction action, c:a form: name or name?key=value."),
            expect: z.array(z.string()).optional().describe("Visible strings proving the intended screen; without them the capture is state-unverified."),
            params: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).optional().describe("Scalar query parameters appended with the action (reserved keys cp-auth/nxProfileId/cp-workflow/cp-ws-doaction are refused)."),
            initial: exerciseInitialSchema(false).optional().describe("With steps: first screen, as in pal_exercise (replaces page/action/params)."),
            steps: z.array(exerciseStepSchema(false)).min(1).max(30).optional().describe("pal_exercise steps run before capture to reach states behind clicks/AJAX; the last step's expect proves the screen.")
        },
        async run(ctx, { page, feature, viewport, fullPage, imageless, workflow, workflowName, action, params, expect, initial, steps } = {}) {
            // Durable render evidence (.palsync/tool-evidence.jsonl), mirroring pal_exercise at
            // its appendToolEvidence call: `palsync review check` is a separate offline process
            // that cannot see ctx, so every path — clean capture, unavailable browser, testing
            // switched off — must leave a row or the responsive gate is unenforceable there.
            // The workflow name is normalized once here (extension stripped) and reused by every
            // selection/route derivation below; the inline require keeps stubbed test modules working.
            let normalizedWorkflowName = null;
            if (workflowName) {
                try { const { normalizeWorkflowName: norm } = require("../core/test"); normalizedWorkflowName = norm(workflowName); } catch (e) { normalizedWorkflowName = String(workflowName); }
            }
            const evidenceBase = (route) => ({
                tool: "pal_screenshot",
                palGuid: ctx.record.palGuid,
                marker: ctx.record.lastModifiedDate,
                sourceDigest: ctx.record.localHash || undefined,
                route: String(route || "/").slice(0, 220),
                sessionId: evidenceSessionId(ctx)
            });
            const persistWarning = "\n\n⚠ Render evidence persistence failed — " +
                "palsync review check will not count this pal_screenshot call.";
            const disabled = testingDisabledResult(ctx, "pal_screenshot");
            if (disabled) {
                // Testing OFF returns before runScreenshot ever runs; ctx.testingEnabled is
                // in-memory MCP state, so this signal row is the only durable trace of the
                // human-gate fallback. viewportName:null keeps it out of any per-route viewport map.
                disabled.evidenceRecorded = appendToolEvidence(ctx.workspaceDir, Object.assign(evidenceBase(screenshotEvidenceIdentity({ kind: workflow, workflowName: normalizedWorkflowName, page, action })), {
                    viewportName: null, renderClean: false, unavailable: true, testingDisabled: true
                }));
                if (!disabled.evidenceRecorded) disabled.message += persistWarning;
                return disabled;
            }
            const res = await runScreenshot(ctx.session, ctx.record.palGuid, { page, viewport, fullPage, imageless, workflow, workflowName, action, params, expect, initial, steps, workspaceDir: ctx.workspaceDir });
            if (ctx.lifecycle) ctx.lifecycle.onActivity();
            if (!res.captured) {
                if (screenshotToolError(res)) res.toolError = true;
                let persistNote = "";
                if (res.available === false) {
                    res.evidenceRecorded = appendToolEvidence(ctx.workspaceDir, Object.assign(evidenceBase(screenshotEvidenceIdentity({ kind: workflow, workflowName: normalizedWorkflowName, page, action })), {
                        viewportName: null, renderClean: false, unavailable: true
                    }));
                    if (!res.evidenceRecorded) persistNote = persistWarning;
                }
                // Build a reason that lists valid choices when the workflow selection was invalid
                let reason = res.reason;
                if (res.blocked === "unknown-workflow-type" && res.availableKinds) {
                    reason += " Available types: " + (res.availableKinds.length ? res.availableKinds.join(", ") : "(none)");
                } else if (res.blocked === "unknown-workflow-name" && res.availableWorkflowNames) {
                    reason += " Available names: " + (res.availableWorkflowNames.length ? res.availableWorkflowNames.join(", ") : "(none)");
                } else if (res.blocked === "reserved-param") {
                    reason += " Reserved keys: cp-auth, nxProfileId, cp-workflow, cp-ws-doaction";
                }
                // A capture of the wrong screen is a targeting FAILURE. It records no render
                // evidence, so it can never satisfy the visual gate; the image is retained only as
                // labelled failure evidence.
                if (res.category === "targeting") {
                    return Object.assign(res, {
                        message: "⚠ STATE NOT REACHED — this is a FAIL, not evidence. The browser rendered a different screen than requested.\n  " +
                            reason + "\nFix the action/params (or the pal), then capture again. Do not treat the retained image as render evidence."
                    });
                }
                return Object.assign(res, {
                    message: (res.available === false ? "Screenshot unavailable: " : "Could not screenshot: ") + reason +
                        (res.validation ? "\n" + formatValidation(res.validation) : "") + persistNote
                });
            }
            // A capture only counts as render evidence when it is a capture of the REQUESTED screen.
            // A capture that targeted an action/route but declared no expect:[...] proves a page
            // rendered, not WHICH page — so it stays out of the gate instead of silently passing it.
            // A capture that targeted nothing has no ambiguity to resolve: the pal's own entry screen
            // is the only screen it could be, and the login-redirect check already proved it isn't
            // the login page. Requiring an expectation there would be pure ceremony.
            const stateTargeted = !!(res.requestedState && (res.requestedState.action || res.requestedState.page || res.requestedState.steps));
            const stateOk = stateTargeted ? res.stateVerified === true : res.stateVerified !== false;
            // A clean capture (no renderError) is the only thing that actually proves the UI renders.
            const auditClean = res.designAudit && res.designAudit.inspected && res.designAudit.errors === 0;
            const screenshotClean = stateOk && !res.renderError && (!res.styleStatus || res.styleStatus.likelyLoaded !== false) && auditClean;
            // One credential-safe identity for this screenshot — derived from the NORMALIZED result
            // metadata (res.kind/res.action/requestedState), never from the raw MCP `action` argument,
            // which for combined c:a actions carries parameter VALUES in its "?k=v" suffix.
            const identity = screenshotEvidenceIdentity({
                kind: res.kind,
                workflowName: normalizedWorkflowName,
                page: (res.requestedState && res.requestedState.page) || page,
                action: res.action,
                paramKeys: (res.requestedState && Array.isArray(res.requestedState.paramKeys)) ? res.requestedState.paramKeys
                    : (params && typeof params === "object" ? Object.keys(params) : []),
                clickPath: res.requestedState && res.requestedState.clickPath
            });
            const visualGate = recordScreenshotEvidence(ctx, {
                route: identity,
                viewportName: res.viewportName,
                clean: screenshotClean
            });
            // Durable row for THIS capture. GATE PREDICATE is render cleanliness only —
            // deliberately NOT screenshotClean above, which also requires designAudit.inspected &&
            // errors === 0: reusing it would silently promote every advisory browser-audit rule to
            // a hard completion blocker (owner decision 2026-07-30 #3). Audit results ride along
            // as REPORTED fields. Severity vocabulary is "error" | "warning" (screenshot.js
            // inspectDesignQuality), not "warn". Plain const — `out` does not exist yet here;
            // the flag is folded into the response fields below, next to visualGate.
            // Persist only safe selection metadata — workflow kind/name and action name are safe;
            // param VALUES must never enter tool-evidence or work-history metadata.
            const safeSelection = {};
            if (workflow) safeSelection.workflow = workflow;
            if (normalizedWorkflowName) safeSelection.workflowName = normalizedWorkflowName;
            // The RAW MCP `action` argument can be a combined c:a string ("openClientSetup?id=9") whose
            // suffix carries parameter VALUES — never persist it. res.action is the normalized action
            // name and res.requestedState.paramKeys the parameter key names.
            if (res.action) safeSelection.action = res.action;
            const resParamKeys = (res.requestedState && Array.isArray(res.requestedState.paramKeys)) ? res.requestedState.paramKeys
                : (params && typeof params === "object" ? Object.keys(params) : []);
            if (resParamKeys.length) safeSelection.paramKeys = [...resParamKeys].sort((a, b) => a < b ? -1 : a > b ? 1 : 0).slice(0, 20);
            const evidenceRecorded = appendToolEvidence(ctx.workspaceDir, Object.assign(evidenceBase(identity), {
                viewportName: res.viewportName,
                renderClean: stateOk && res.captured === true && !res.renderError &&
                    (!res.styleStatus || res.styleStatus.likelyLoaded !== false),
                // Distinguishes "the page threw" from "we cannot prove this is the right page" in
                // `palsync review check` output; both are equally not-clean for the gate.
                stateUnverified: stateOk ? undefined : true,
                auditErrors: (res.designAudit && res.designAudit.errors) || 0,
                auditRules: [...new Set(((res.designAudit && res.designAudit.findings) || [])
                    .filter(f => f.severity === "error" || f.severity === "warning")
                    .map(f => String(f.rule).slice(0, 60)))].sort((a, b) => a < b ? -1 : a > b ? 1 : 0).slice(0, 10),
                selection: Object.keys(safeSelection).length ? safeSelection : undefined
            }));
            // Save the PNG to a file the harness can Read, and return MCP image content so a
            // vision-capable model sees the render inline. The run-dir copies stay as the human
            // evidence trail; the agent-visible refs below are stable content-addressed paths.
            let filePath = null;
            let auditPath = null;
            let stablePngRef = null;
            let stableAuditRef = null;
            let run = null;
            const featureLabel = feature || (page ? "page-" + page : (res.kind || "pal") + "-" + res.viewportName);
            try {
                run = createWorkHistoryRun(ctx.workspaceDir, { tool: "pal_screenshot", feature: featureLabel });
                if (!imageless) filePath = writeArtifactFile(run, "screenshot-" + res.viewportName + ".png", Buffer.from(res.pngBase64, "base64"));
                auditPath = writeArtifactFile(run, "design-audit.json", JSON.stringify(res.designAudit || { inspected: false }, null, 2), "utf8");
                // Work-history metadata persists only safe selection names — no param values. Same
                // normalized source as the durable row above (res.action + requestedState.paramKeys).
                const metadataSelection = {};
                if (workflow) metadataSelection.workflow = workflow;
                if (normalizedWorkflowName) metadataSelection.workflowName = normalizedWorkflowName;
                if (res.action) metadataSelection.action = res.action;
                if (resParamKeys.length) metadataSelection.paramKeys = [...resParamKeys].sort((a, b) => a < b ? -1 : a > b ? 1 : 0).slice(0, 20);
                writeRunMetadata(run, {
                    palGuid: ctx.record.palGuid,
                    palName: ctx.record.palName,
                    page: page || null,
                    url: res.url,
                    kind: res.kind,
                    viewportName: res.viewportName,
                    viewport: res.viewport,
                    fullPage: !!fullPage,
                    renderError: res.renderError || null,
                    styleStatus: res.styleStatus || null,
                    designAudit: res.designAudit || null,
                    selection: Object.keys(metadataSelection).length ? metadataSelection : null,
                    artifact: filePath ? pathMod.basename(filePath) : null,
                    designAuditArtifact: auditPath ? pathMod.basename(auditPath) : null,
                    smallDims: res.smallDims || null
                });
                writeRunNotes(run, [
                    "# pal_screenshot",
                    "",
                    "- Feature: " + featureLabel,
                    "- URL: " + res.url,
                    "- Kind: " + (res.kind || "web"),
                    "- Viewport: " + res.viewportName + " " + res.viewport.width + "x" + res.viewport.height,
                    "- Full page: " + (!!fullPage),
                    "- Artifact: `" + (filePath ? pathMod.basename(filePath) : "not written") + "`",
                    "- Design audit: `" + (auditPath ? pathMod.basename(auditPath) : "not written") + "`",
                    "- " + formatStyleStatus(res.styleStatus),
                    "- " + formatDesignAudit(res.designAudit),
                    res.renderError ? "- Runtime render error: " + res.renderError.message : "- Runtime render error: none"
                ]);
                // Stable agent-visible refs: PNG bytes hash byte-accurately, audit JSON canonically.
                try {
                    if (!imageless && res.pngBase64) stablePngRef = writeContentAddressedArtifact(ctx.workspaceDir, "pal_screenshot", Buffer.from(res.pngBase64, "base64"));
                    if (res.designAudit) stableAuditRef = writeContentAddressedArtifact(ctx.workspaceDir, "pal_screenshot", res.designAudit);
                } catch (e) { /* best-effort */ }
            } catch (e) { /* best-effort */ }
            const errBlock = res.renderError
                ? "\n\n⚠ RUNTIME RENDER ERROR — the page did NOT render its UI; it threw at runtime:\n"
                    + "  " + res.renderError.message
                    + (res.renderError.workflow ? "\n  workflow: " + res.renderError.workflow : "")
                    + (res.renderError.function ? "  function: " + res.renderError.function : "")
                    + (res.renderError.methodCalled ? "\n  at: " + res.renderError.methodCalled : "")
                    + (res.renderError.line ? " (approx. line " + res.renderError.line + ")" : "")
                    + "\nThis is a FAIL — pal_test passing only means the workflow COMPILES. Fix the fault, push, and screenshot again before declaring the screen done."
                : "";
            const auditFailures = res.designAudit && res.designAudit.findings
                ? res.designAudit.findings.filter(f => f.severity === "error") : [];
            const auditBlock = auditFailures.length
                ? "\n\n⚠ DESIGN AUDIT FAILED — fix these rendered facts and re-capture this viewport:\n" +
                    auditFailures.map(f => "  - " + f.rule + ": " + f.message +
                        (f.samples && f.samples.length ? " [" + f.samples.join(", ") + "]" : "")).join("\n")
                : "";
            const echoedPng = stablePngRef || filePath;
            const echoedAudit = stableAuditRef || auditPath;
            // State is reported truthfully next to the image: verified, or explicitly unproven.
            const stateLine = res.stateVerified === true
                ? "\n  state: VERIFIED — " + (res.requestedState.expect || []).map(s => JSON.stringify(s)).join(", ") + " all visible"
                : (stateTargeted
                    ? "\n  ⚠ state: NOT VERIFIED — you targeted " + (res.requestedState.steps ? res.requestedState.steps + " step(s)" : res.requestedState.action ? "action " + res.requestedState.action : "page " + res.requestedState.page) +
                        " but declared no expect:[...], so this image is not proven to be that screen and does NOT count toward the render gate." +
                        " Re-capture with expect:[<visible strings that prove the screen>]." +
                        (res.requestedState.steps ? "" : " Observed headings: " + ((res.observedState && res.observedState.headings.length) ? res.observedState.headings.map(h => JSON.stringify(h)).join(", ") : "(none)") + ".")
                    : "");
            const text = (res.kind ? res.kind.toUpperCase() : "WEB") + " screenshot captured — " + res.viewportName + " " + res.viewport.width + "x" + res.viewport.height +
                (fullPage ? " (full page)" : "") + "\n  url=" + res.url + stateLine +
                "\n  " + formatStyleStatus(res.styleStatus) +
                "\n  " + formatDesignAudit(res.designAudit) +
                "\n  " + (visualGate.complete
                    ? "Responsive coverage (pal-review): desktop and mobile captured for this screen."
                    : visualGate.missing.length
                        ? "Responsive coverage (pal-review): clean " + visualGate.missing.join(" and ") + " capture still needed for this screen" +
                            (visualGate.missing.includes(visualGate.viewportName) ? "; this capture was not clean." : ".")
                        : "Responsive coverage (pal-review): this screen is covered; still missing clean captures for " + visualGate.incomplete.join(", ") + ".") +
                (echoedPng ? "\n  PNG saved to: " + echoedPng : "") +
                (echoedAudit ? "\n  Design audit saved to: " + echoedAudit : "") + errBlock + auditBlock +
                (evidenceRecorded ? "" : persistWarning);
            // Attach the c.debug trail (prime evidence beside a renderError) BEFORE assembling the
            // content blocks, so the debug text rides the visible text block too.
            const out = await withServerDebug(ctx, screenshotEnvelopeProjection(res, {
                pngFile: echoedPng,
                designAuditFile: echoedAudit,
                visualGate,
                evidenceRecorded,
                message: text
            }));
            // Inline a downscaled JPEG so the render doesn't ride at full resolution in every
            // subsequent turn's context; the full-res PNG is still on disk at pngFile. Falls back
            // to the full PNG if the in-page re-encode failed.
            if (imageless) {
                out.content = [{ type: "text", text: out.message }];
            } else {
                const inlineImage = res.jpegSmallBase64
                    ? { type: "image", data: res.jpegSmallBase64, mimeType: "image/jpeg" }
                    : { type: "image", data: res.pngBase64, mimeType: "image/png" };
                out.content = [
                    { type: "text", text: out.message },
                    inlineImage
                ];
            }
            return out;
        }
    },
    {
        name: "pal_exercise",
        description: "Exercise last-pushed actions end-to-end and assert results. Read local markup first; do not discover fields or selectors by retries. Steps stop at the first failure. WEB steps use action+params; console/transaction opens its first screen with initial and reaches later screens by clicking rendered link text (step action/page is rejected there, never ignored). Scope duplicate controls with within and unique {{runId}}. waitFor waits a bounded time for the step's existing expect/absent to become true by polling visible text only (never replaying the mutation). Use after create/edit/delete.",
        inputShape: {
            steps: z.array(exerciseStepSchema()).min(1).max(30).optional().describe("Ordered; stops at first failure."),
            initial: exerciseInitialSchema().optional().describe("First screen to establish and verify before step 1."),
            workflow: z.enum(["console", "web", "transaction"]).optional().describe("Engine; default auto-detected."),
            browser: z.boolean().optional().describe("Force a real browser for a WEB pal instead of fetch."),
            viewport: z.enum(["desktop", "mobile"]).optional().describe("Viewport; default desktop."),
            check: z.string().max(32).optional().describe("GOAL.md acceptance-check id: runs that check's script; omit steps/initial/workflow.")
        },
        async run(ctx, { steps, workflow, viewport, initial, browser, check } = {}) {
            const disabled = testingDisabledResult(ctx, "pal_exercise");
            if (disabled) return disabled;
            // A GOAL.md check owns its whole script: mixing explicit exercise arguments with `check`
            // would silently run something other than the approved script.
            let goalCheck = null;
            if (check !== undefined) {
                if (steps !== undefined || initial !== undefined || workflow !== undefined || viewport !== undefined || browser !== undefined) {
                    return { ran: false, check, toolError: true, message: "pal_exercise — check " + JSON.stringify(check) +
                        " runs the GOAL.md script; omit steps, initial, workflow, viewport, and browser." };
                }
                if (!ctx.workspaceDir) {
                    return { ran: false, check, message: "pal_exercise — check " + JSON.stringify(check) + " needs a workspace with GOAL.md." };
                }
                const parsedGoal = readGoal(ctx.workspaceDir);
                if (!parsedGoal) {
                    return { ran: false, check, message: "pal_exercise — no GOAL.md in " + ctx.workspaceDir + "; cannot resolve check " + JSON.stringify(check) + "." };
                }
                if (!parsedGoal.ok) {
                    return { ran: false, check, message: "pal_exercise — GOAL.md is malformed: " + (parsedGoal.error || "it could not be parsed") };
                }
                goalCheck = parsedGoal.checks.find(value => value.id === check) || null;
                if (!goalCheck) {
                    const known = parsedGoal.checks.map(value => value.id);
                    return { ran: false, check, message: "pal_exercise — GOAL.md has no acceptance check " + JSON.stringify(check) +
                        (known.length ? "; known ids: " + known.join(", ") : "; it has no checks") + "." };
                }
                if (goalCheck.scriptError) {
                    return { ran: false, check, message: "pal_exercise — GOAL.md acceptance check " + goalCheck.id + " has an invalid script: " + goalCheck.scriptError };
                }
                if (!goalCheck.script) {
                    return { ran: false, check, message: "pal_exercise — GOAL.md acceptance check " + goalCheck.id + " has no exercise script; verify it by review." };
                }
                steps = goalCheck.script.steps;
                workflow = goalCheck.script.workflow;
                viewport = goalCheck.script.viewport;
                initial = goalCheck.script.initial;
                browser = goalCheck.script.browser;
            }
            if (!Array.isArray(steps) || !steps.length) {
                return { ran: false, toolError: true, message: "pal_exercise — pass steps, or check with a GOAL.md acceptance-check id." };
            }
            const res = await runExercise(ctx.session, ctx.record.palGuid, { steps, workflow, viewport, initial, browser, workspaceDir: ctx.workspaceDir },
                { saveDownload: exerciseDownloadSink(ctx) });
            if (ctx.lifecycle) ctx.lifecycle.onActivity();
            // Failure-only durable artifacts: a failed/blocked browser run with captured evidence
            // persists steps.json, browser-events.json, the accessibility snapshot (or screen-hints
            // fallback), the bounded failure JPEG, metadata, and notes under .agent-work-history/.
            // The JPEG base64 rides the result only as far as this persistence point — it is
            // stripped before the result is returned, so it never reaches the calling agent.
            if (res.evidence) {
                try {
                    res.artifacts = persistExerciseFailure(ctx, res, steps, viewport) ||
                        { dir: null, incomplete: ["work-history run"] };
                } catch (e) {
                    // Durable diagnostics are best-effort. A filesystem failure must not erase the
                    // primary exercise result or make a failed run look successful.
                    res.artifacts = { dir: null, incomplete: ["work-history run"] };
                }
                if (res.evidence.jpegBase64 != null) {
                    // The JPEG base64 never reaches the caller: it is either accounted for by byte
                    // size after a successful write, or explicitly marked unavailable when the
                    // write failed — never silently dropped or returned.
                    if (res.artifacts && res.artifacts.jpeg) {
                        res.evidence.jpegBytes = Math.round((res.evidence.jpegBase64.length * 3) / 4);
                    } else {
                        res.evidence.jpegUnavailable = true;
                    }
                    delete res.evidence.jpegBase64;
                }
            }
            // Functional exercise proves behavior, not responsive visual quality. Only paired,
            // audited pal_screenshot captures can satisfy the page-level render gate.
            const out = Object.assign({}, res, { message: formatExercise(res) });
            if (exerciseToolError(res)) out.toolError = true;
            if (res.ran === true && res.pass === true) {
                const boundedUnique = values => [...new Set(values.map(value => String(value).slice(0, 80)))].slice(0, 10);
                const summary = {
                    stepCount: Math.min(30, steps.length),
                    webActions: boundedUnique(steps.map(step => step && step.action).filter(Boolean)),
                    browserInteractionCount: Math.min(30, steps.reduce((count, step) =>
                        count + (step && step.page ? 1 : 0) + (step && step.click ? 1 : 0) +
                        (step && step.fill ? Object.keys(step.fill).length : 0), 0)),
                    filledFields: boundedUnique(steps.flatMap(step => step && step.fill ? Object.keys(step.fill) : [])),
                    positiveAssertionCount: Math.min(100, steps.reduce((count, step) => count + ((step && step.expect) || []).length, 0)),
                    absenceAssertionCount: Math.min(100, steps.reduce((count, step) => count + ((step && step.absent) || []).length, 0)),
                    workflow: String(res.kind || workflow || "unknown").slice(0, 40),
                    viewport: String(viewport || "desktop").slice(0, 40)
                };
                const evidence = {
                    tool: "pal_exercise",
                    palGuid: ctx.record.palGuid,
                    marker: ctx.record.lastModifiedDate,
                    sourceDigest: ctx.record.localHash || undefined,
                    runId: res.runId,
                    kind: res.kind,
                    mode: res.mode,
                    summary,
                    sessionId: evidenceSessionId(ctx)
                };
                if (goalCheck) {
                    evidence.check = goalCheck.id;
                    evidence.scriptDigest = goalCheck.scriptDigest;
                }
                out.evidenceRecorded = appendToolEvidence(ctx.workspaceDir, evidence);
                if (!out.evidenceRecorded) out.message +=
                    "\n\n⚠ Behavior passed, but exercise evidence persistence failed. " +
                    "palsync review check will not count this run.";
            }
            return out;
        }
    },
    {
        name: "pal_seo_audit",
        description: "Audit last-pushed WEB pages: SEO, crawler files, advisory Lighthouse (lighthouse:false skips). Lists each problem, fix, passing check. Use palbuilder-seo first. No console pals.",
        inputShape: Object.assign({}, diagnosticInputShape, { lighthouse: z.boolean().optional() }),
        async run(ctx, args = {}) {
            const disabled = testingDisabledResult(ctx, "pal_seo_audit");
            if (disabled) return disabled;
            const res = await runSeoAudit(ctx.session, ctx.record.palGuid, ctx.record, ctx.workspaceDir,
                { lighthouse: args.lighthouse !== false });
            if (ctx.lifecycle) ctx.lifecycle.onActivity(); // audit takes the lock via preview — re-arm idle
            if (!res.audited) {
                return Object.assign(res, { message: "SEO audit could not run: " + res.reason +
                    (res.validation && res.validation.length ? "\n" + formatValidation(res.validation) : "") });
            }
            const dirtyNote = res.dirty
                ? "\n⚠ You have un-pushed local changes (" + (res.dirtyFiles || []).join(", ") + "). This audit reflects the LAST PUSHED version — pal_push, then audit again to check your latest edits."
                : "";
            const envelopeResults = seoEnvelopeResults(res);
            const source = Object.assign({}, res, {
                ok: (res.errors || 0) === 0,
                filesChecked: null,
                findings: envelopeResults.findings,
                passing: envelopeResults.passing,
                debug: dirtyNote || null
            });
            const projection = seoEnvelopeProjection(source);
            return Object.assign({
                audited: !!res.audited,
                errors: res.errors || 0,
                warnings: res.warnings || 0,
                dirty: !!res.dirty,
                dirtyFiles: res.dirtyFiles || []
            }, envelopeFields(ctx.workspaceDir, "pal_seo_audit", source, args, projection,
                res.lighthouseSummary ? { lighthouse: lighthouseEnvelopeField(res) } : null));
        }
    },
    {
        name: "pal_seo_check",
        description: "Offline SEO checks on LOCAL source files (no push): lint (head tags, headings, alt, canonicals, internal links), schema (JSON-LD fields), drift (mode snapshot|diff against a baseline), agentic (robots.txt AI crawlers, llms.txt, 404). For the rendered page use pal_seo_audit.",
        needsCtx: false,
        inputShape: {
            check: z.enum(["lint", "schema", "drift", "agentic"]),
            mode: z.enum(["snapshot", "diff"]).optional(),
            domain: z.string().optional(),
            baseline: z.string().optional(),
            maxFindings: z.number().int().positive().optional()
        },
        async run(ctx, args = {}) {
            const res = runLocalSeo(args.check, ctx.workspaceDir, { mode: args.mode, domain: args.domain, baseline: args.baseline });
            const cap = args.maxFindings || 100;
            const findings = res.findings || [];
            const out = Object.assign({}, res, { ok: (res.errors || 0) === 0, findings: findings.slice(0, cap) });
            if (findings.length > cap) out.findingsOmitted = findings.length - cap;
            delete out.blockList;
            return Object.assign(out, { message: JSON.stringify(out) });
        }
    },
    {
        name: "pal_context",
        description: "Load an on-demand PalSync contract section by exact id or keyword query (sync-workflow, creating-files, datasets). For LOCAL structural impact before an edit, use pal_impact({target}) instead.",
        needsCtx: false,
        inputShape: {
            section: z.enum(["sync-workflow", "creating-files", "datasets"]).optional(),
            query: z.string().optional().describe("Keywords used when the exact section id is unknown.")
        },
        async run(ctx, { section, query } = {}) {
            const sections = onDemandSyncSections();
            let ids = section ? [section] : query ? routeItems(query, sections) : [];
            if (!ids.length && !section && !query) {
                const catalog = sections.map(item => ({ id: item.id, keywords: item.keywords }));
                return { ran: true, sections: [], message: JSON.stringify({ sections: catalog }) };
            }
            ids = [...new Set(ids)];
            const selected = sections.filter(item => ids.includes(item.id)).map(item => ({ id: item.id, content: item.content }));
            return { ran: true, sections: selected, message: JSON.stringify({ sections: selected }) };
        }
    },
    {
        name: "pal_stats",
        description: "Report this session's PalSync stats: model usage (when the harness exposes it), tool calls/bytes/durations, injected-context size, and verification-evidence counts. Offline and read-only.",
        needsCtx: false,
        inputShape: {},
        async run(ctx) {
            // ctx.requestMeta carries live harness counters the caller already has (Pi passes its
            // session usage through MCP request _meta), so no bookkeeping call has to precede this.
            const runtime = ctx.requestMeta && ctx.requestMeta["palsync/runtime"];
            const stats = buildSessionStats(ctx.workspaceDir, { tools: TOOLS, runtime });
            return { ran: true, stats, message: formatSessionStats(stats) };
        }
    },
    {
        name: "pal_impact",
        description: "Inspect exact LOCAL structural impact before editing a page/fragment: direct dependencies, dependents, and registration state from pal.json + markup references. Deterministic and offline; never checks the live server or runtime-selected relationships. For contract sections use pal_context.",
        needsCtx: false,
        inputShape: {
            target: z.string().optional().describe("Exact POSIX workspace-relative pages/ or fragments/ markup path for local structural impact, e.g. fragments/navbar.html.")
        },
        async run(ctx, { target } = {}) {
            if (target === undefined) {
                return formatImpactResult(createImpactError("invalid-target", undefined));
            }
            let record = null;
            try { record = await palsyncfile.read(ctx.workspaceDir); } catch (e) { /* optional context */ }
            const snapshot = buildImpactSnapshot(ctx.workspaceDir);
            const analysis = buildStructuralImpact(snapshot, record);
            return formatImpactResult(resolveImpactTarget(analysis, target));
        }
    },
    {
        name: "pal_resources",
        description: "Refresh .resources/: read-only copies of the pals this pal reaches (its chain, modules, and the resource pals visible to every pal such as CloudPiston Resource), one pulled-pal-shaped folder each. Runs at session start; call again only if one of them or the chain itself changed. Never edit .resources/ — it is rewritten on every refresh. Only workflows are guaranteed to arrive with content: other files may be EMPTY placeholders until read, so check first — a file that already has content is not fetched. To get content, pass pal: an ordinary pal is fetched WHOLE with one GetPal (type + file optional, just to name what you need); a repository, shadow or system pal needs pal + type + file and returns that ONE file. Nothing else in .resources/ is touched.",
        inputShape: {
            pal: z.string().optional().describe("Chain pal folder name under .resources/ (or its guid) to fetch content for."),
            type: z.string().optional().describe("With file: attachment|document|email|fragment|image|page|script|style|wizard (folder names like fragments also accepted)."),
            file: z.string().optional().describe("With type: file name exactly as listed in that pal's folder, including any subfolder (e.g. contacts/list.html).")
        },
        async run(ctx, { pal, type, file } = {}) {
            // "Runs automatically at session start" made this one of the very first calls of a
            // session — reusing the cached resolve (see resolvePalForRead) instead of its own
            // fresh full-account walk matters a lot here.
            const resolved = await resolvePalForRead(ctx);
            if (!resolved) return { ok: false, message: "Could not resolve this pal on the server." };
            if (pal || type || file) {
                const one = await fetchResourceFile(ctx.session, resolved, ctx.workspaceDir, { pal, type, file });
                return Object.assign(one, {
                    message: !one.ok ? "Could not read the file: " + one.reason
                        : one.mode === "already-present"
                            ? (one.note || one.path + " already has its content (" + one.bytes + " bytes) — nothing to fetch; read it from .resources/.")
                        : one.mode === "full-pal"
                            ? "Fetched " + one.pal + " in full with one GetPal: " + one.files + " file(s) now have real content under .resources/" + one.pal + "/" +
                              (one.path ? " (including " + one.path + ")" : "")
                            : "Wrote " + one.bytes + " byte(s) to " + one.path + (one.bytes === 0 ? " (the file is genuinely empty on the server)" : "")
                });
            }
            const res = await fetchAndExtract(ctx.session, resolved, ctx.workspaceDir);
            if (!res.ok) return Object.assign(res, { message: "Chain fetch did not complete: " + res.reason });
            return Object.assign(res, {
                message: res.entries.length
                    ? "Extracted " + res.entries.length + " chain resource(s) to .resources/:\n" +
                      res.entries.map(e => "   - " + e.slug + (e.name ? " (" + e.name + ")" : "") + (e.module ? " [module]" : "") + " — " + e.files + " file(s)").join("\n")
                    : "No chain resources found for this pal."
            });
        }
    },
    {
        name: "pal_repo_fetch",
        description: "Download file content from THIS workspace's repository pal, which was pulled as structure only (its files are empty until fetched, and can be large images or Word attachments). One file per call needs no approval. More than one needs askedUser:true, attesting the developer asked for exactly those files — ask them how many and which; never fetch 'all'. Per-call file/byte limits come from .palsync.json repoFetch. A name not in pal.json is refused.",
        needsLock: false,
        inputShape: {
            type: z.string().optional().describe("Single file: attachment|document|email|fragment|image|page|script|style|wizard|workflow (folder names like attachments also accepted)."),
            file: z.string().optional().describe("Single file: name exactly as listed in pal.json, including any subfolder."),
            files: z.array(z.object({ type: z.string(), file: z.string() })).optional().describe("Several files (requires askedUser:true)."),
            askedUser: z.boolean().optional().describe("Required for more than one file: the developer asked for exactly this batch.")
        },
        async run(ctx, { type, file, files, askedUser } = {}) {
            const requested = Array.isArray(files) && files.length ? files : (type || file ? [{ type, file }] : []);
            const resolved = await resolvePalForRead(ctx);
            if (!resolved) return { ok: false, message: "Could not resolve this pal on the server." };
            const res = await fetchRepoFiles(ctx.session, resolved, ctx.workspaceDir, ctx.record, { files: requested, askedUser: !!askedUser });
            if (res.fetched > 0) await ctx.persist();
            if (!res.ok) return Object.assign(res, { message: (res.refused === "interview-needed" ? "" : "REFUSED (" + res.refused + "): ") + res.reason });
            const line = r => "   - " + r.path + " — " + r.status +
                (r.bytes != null ? " (" + r.bytes + " bytes)" : "") + (r.reason ? ": " + r.reason : "");
            return Object.assign(res, {
                message: "Fetched " + res.fetched + " file(s), " + res.bytes + " bytes.\n" + res.results.map(line).join("\n") +
                    (res.results.some(r => r.status === "budget") ? "\nStopped at the per-call byte budget; ask the developer before fetching the rest." : "")
            });
        }
    },
    {
        name: "pal_ast",
        description: "Syntax-aware STRUCTURAL search + conservative rewrite over the 14 manifest folders via the pinned ast-grep binary. Matches code SHAPES, not text: regex and plain-text search are grep/read territory (refused). Search returns file:line + matched text for whole matched nodes (bare patterns reach element TEXT, never attribute interiors). A rewrite writes byte-identically when applied, only inside the manifest folders (pal.json/.palsync.json never written; maxFiles overruns refused), and lints ONLY the written files, advisory.",
        needsCtx: false,
        inputShape: {
            mode: z.enum(["search", "rewrite"]).optional().describe("search (default) returns matches; rewrite returns a dry-run diff, written only with apply:true."),
            pattern: z.string().describe("Complete AST node shape to match in the selected lang: exact strings + $VAR / $$$ metavariables only (no regex, no plain text)."),
            rewrite: z.string().optional().describe("Full replacement node for mode:rewrite / apply:true (required there)."),
            lang: z.enum(["html", "javascript", "css", "json"]).describe("Language the pattern is parsed in."),
            paths: z.array(z.string()).optional().describe("Workspace-relative paths narrowing the search within the 14 manifest folders (default: all of them)."),
            apply: z.boolean().optional().describe("Write the rewrite matching the last dry-run for these same inputs; refuses on drift."),
            maxResults: z.number().int().positive().optional().describe("Match cap for search (default 20)."),
            maxFiles: z.number().int().positive().optional().describe("Changed-file cap for rewrite/apply (default 25; explicit override allowed up to 500).")
        },
        async run(ctx, args = {}) {
            const res = runAst(ctx, args);
            const extra = {};
            if (res.preview) {
                // Dry-run diff preview belongs in the returned message, not only the artifact.
                extra.summary = {
                    filesChanged: res.preview.filesChanged,
                    matches: res.preview.matches,
                    unchanged: res.preview.unchanged,
                    diff: res.preview.diff.slice(0, 600) + (res.preview.diff.length > 600 ? "…" : "")
                };
            } else if (res.applied) {
                // An applied rewrite must never return ok:true with zero evidence of what was written.
                extra.summary = {
                    filesChanged: res.applied.filesChanged,
                    matchesApplied: res.applied.matchesApplied,
                    findings: (res.applied.findings || []).length,
                    alreadyApplied: !!res.applied.alreadyApplied,
                    writeError: res.applied.writeError
                        ? { file: res.applied.writeError.file, message: res.applied.writeError.message, filesWritten: res.applied.writeError.filesWritten || [] }
                        : null
                };
            }
            return Object.assign(
                res,
                envelopeFields(ctx.workspaceDir, "pal_ast", res, args, astEnvelopeProjection(res, args), Object.keys(extra).length ? extra : null)
            );
        }
    },
    {
        name: "pal_goal_lint",
        description: "Lint GOAL.md offline: parse errors, draft status, unverifiable acceptance checks, and exercise-script problems. Read-only; one line per finding plus a summary.",
        needsCtx: false,
        inputShape: {},
        async run(ctx) {
            const goalPath = pathMod.join(ctx.workspaceDir, "GOAL.md");
            let text;
            try { text = fs.readFileSync(goalPath, "utf8"); }
            catch (e) {
                if (e && e.code === "ENOENT") {
                    return { ran: true, findings: [], errors: 0, warnings: 0, message: "No GOAL.md in " + ctx.workspaceDir + "; nothing to lint." };
                }
                return { ran: false, message: "Could not read " + goalPath + ": " + (e && e.message ? e.message : e) };
            }
            const findings = lintGoal(text);
            const errors = findings.filter(finding => finding.severity === "error").length;
            const warnings = findings.filter(finding => finding.severity === "warn").length;
            if (ctx.lifecycle) ctx.lifecycle.onActivity();
            return { ran: true, findings, errors, warnings, message: formatGoalLint(findings) };
        }
    },
    {
        name: "pal_capture_baseline",
        description: "Explicitly capture or refresh the optional regression baseline. Requires the operator's exact approval phrase bound to this Pal GUID and observed server revision; refuses local/server drift, validation or evidence failures. Never pushes or saves production data.",
        inputShape: {
            revision: z.string().describe("Exact server revision from pal_status."),
            approval: z.string().describe("Exact operator phrase: CAPTURE <pal-guid> @ <revision>.")
        },
        async run(ctx, args = {}) {
            const disabled = testingDisabledResult(ctx, "pal_capture_baseline");
            if (disabled) return disabled;
            const res = await captureBaseline(ctx.session, ctx.record, ctx.workspaceDir, args);
            if (ctx.lifecycle) ctx.lifecycle.onActivity();
            return Object.assign(res, { approvalRequired: captureApproval(ctx.record, args.revision || "<revision>"),
                message: res.summary || (res.captured ? "Baseline captured." : "BASELINE NOT CAPTURED — " + res.reason) });
        }
    },
    {
        name: "pal_regression",
        description: "Brownfield regression check against baseline/baseline.json (optional; captured on demand). FIRST compares the baseline's mapped marker to the live server — moved => STALE, stops (never verdicts against a stale baseline). Then re-runs validate / pal_test / page-H1 checks vs the baseline, separating CAUSED failures from INHERITED (known_issues) ones; eyeball_only viewports are needs-human, never auto-passed.",
        inputShape: {},
        async run(ctx, args = {}) {
            const disabled = testingDisabledResult(ctx, "pal_regression");
            if (disabled) return disabled;
            const res = await runRegression(ctx.session, ctx.record, ctx.workspaceDir);
            if (ctx.lifecycle) ctx.lifecycle.onActivity(); // runs pal_test — takes the lock, re-arm idle
            // A regression that never ran (no baseline, read error) has nothing to archive, so it keeps
            // its plain summary rather than writing an empty artifact.
            if (res.ran !== true) return Object.assign(res, { message: res.summary || res.reason || "" });
            // The envelope exists so the verdict is verifiable from disk instead of by reading the
            // transcript; the projection carries `summary` so the outcome is still the readable part.
            return Object.assign(res, envelopeFields(ctx.workspaceDir, "pal_regression", res, args,
                regressionEnvelopeProjection(res), regressionEnvelopeExtras(res)));
        }
    },
    {
        name: "pal_sync_datasets",
        description: "Create or update dataset TABLES on the server from pal.json's dataset definitions (it saves the pal first — editing datasets/<name>.json alone only changes the definition, not the table). " +
            "Default is a SAFE sync: create if missing, additive changes only, never deletes data. " +
            "recreate:true DROPS AND REBUILDS a table, DELETING ALL ITS ROWS, and requires a separate exact typed confirmation — it can't happen by accident.",
        inputShape: Object.assign({
            datasets: z.array(z.string()).optional(),
            recreate: z.boolean().optional(),
            confirmRecreate: z.string().optional(),
            force: z.boolean().optional()
        }, diagnosticInputShape),
        async run(ctx, args = {}) {
            const { datasets, recreate = false, confirmRecreate, force = false } = args;
            const res = await syncDatasets(ctx.session, ctx.record, ctx.workspaceDir, { datasets, recreate, confirmRecreate, force });
            if (ctx.lifecycle) ctx.lifecycle.onActivity(); // sync saves + locks — re-arm the idle timer
            if (res.synced) {
                // The push inside sync advanced the baseline — persist it.
                if (res.saveResult && res.saveResult.serverPaths) refreshBaseline(ctx.record, ctx.workspaceDir, res.saveResult.serverPaths);
                await ctx.persist();
                ctx.renderViewportEvidence = {};
                const verb = res.recreated ? "RECREATED (dropped + rebuilt, data deleted)" : "synced (created/updated, data kept)";
                const freeformNote = (res.freeformDefaulted && res.freeformDefaulted.length)
                    ? "\nSet freeform:true on " + res.freeformDefaulted.join(", ") + " (required so the table gets real per-field columns; without it column queries throw \"Unknown column\" at runtime). This was written back to pal.json."
                    : "";
                return Object.assign(res, {
                    message: "Datasets " + verb + " on the server — " + res.targets.length + " table(s):\n" +
                        res.schemas.map(s => "   - " + s).join("\n") +
                        "\nThe tables now match these schemas. (A dataset table exists only after this step — editing the .json alone never creates it.)" + freeformNote
                });
            }
            if (res.refused === "recreate-unconfirmed") {
                return Object.assign(res, { message: "REFUSED (recreate not confirmed): " + res.reason });
            }
            if (res.refused === "save-failed") {
                const sr = res.saveResult || {};
                const source = Object.assign({}, res, {
                    ok: false,
                    filesChecked: sr.lint ? sr.lint.filesChecked : null,
                    findings: datasetSaveFindings(res)
                });
                return Object.assign(res, envelopeFields(ctx.workspaceDir, "pal_sync_datasets", source, args));
            }
            if (res.refused === "no-datasets" || res.refused === "unknown-dataset") {
                return Object.assign(res, { message: "REFUSED: " + res.reason });
            }
            return Object.assign(res, { message: "Dataset sync did not complete: " + (res.reason || res.refused || "unknown") });
        }
    },
    {
        name: "pal_data_set",
        description: "Create or update a pal-level Data map (pal.getData(\"name\")) in pal.json — the MCP builds the correct serialized shape (values.entry[].string: [key, value]) so you never hand-write it. FULL REPLACE of that name's key/value set, not a delta. Local file edit only (no server call) — pal_push to send it.",
        needsCtx: false,
        inputShape: {
            name: z.string().describe("The Data name, read on the server via pal.getData(\"<name>\")."),
            values: z.record(z.string(), z.string()).describe("The complete key/value set for this Data — replaces any existing values under this name.")
        },
        async run(ctx, { name, values } = {}) {
            let res;
            try { res = upsertData(ctx.workspaceDir, name, values); }
            catch (e) { return { ok: false, message: "REFUSED: " + e.message }; }
            return Object.assign(res, {
                ok: true,
                message: (res.created ? "Created" : "Updated") + " Data \"" + res.name + "\" with " +
                    res.entry.Data.values.entry.length + " key/value pair(s) in pal.json (and its data/" +
                    res.name + ".json mirror). pal_push to send it."
            });
        }
    },
    {
        name: "pal_data_delete",
        description: "Delete a pal-level Data map by name from pal.json (and its data/<name>.json mirror). Local file edit only (no server call) — pal_push to send the removal.",
        needsCtx: false,
        inputShape: { name: z.string().describe("The Data name to delete.") },
        async run(ctx, { name } = {}) {
            let res;
            try { res = deleteData(ctx.workspaceDir, name); }
            catch (e) { return { ok: false, message: "REFUSED: " + e.message }; }
            return Object.assign(res, {
                ok: res.deleted,
                message: res.deleted
                    ? "Deleted Data \"" + res.name + "\" from pal.json. pal_push to send the removal."
                    : "No Data named \"" + res.name + "\" was found in pal.json — nothing to delete."
            });
        }
    },
    {
        name: "pal_datalist_set",
        description: "Create or update a pal-level DataList (pal.getDataList(\"name\")) in pal.json — the MCP builds the correct serialized shape (cols.string / recs[\"string-array\"][].string) so you never hand-write it. FULL REPLACE of that name's columns and rows, not a delta. Local file edit only (no server call) — pal_push to send it.",
        needsCtx: false,
        inputShape: {
            name: z.string().describe("The DataList name, read on the server via pal.getDataList(\"<name>\")."),
            columns: z.array(z.string()).describe("Column names, in order."),
            rows: z.array(z.array(z.string())).optional().describe("Each row is an array of cell values, one per column, in the same order as columns. Omit for an empty table.")
        },
        async run(ctx, { name, columns, rows = [] } = {}) {
            let res;
            try { res = upsertDataList(ctx.workspaceDir, name, columns, rows); }
            catch (e) { return { ok: false, message: "REFUSED: " + e.message }; }
            const list = res.entry.DataList;
            return Object.assign(res, {
                ok: true,
                message: (res.created ? "Created" : "Updated") + " DataList \"" + res.name + "\" — " +
                    list.cols.string.length + " column(s), " + list.recs["string-array"].length +
                    " row(s) in pal.json (and its datalists/" + res.name + ".json mirror). pal_push to send it."
            });
        }
    },
    {
        name: "pal_datalist_delete",
        description: "Delete a pal-level DataList by name from pal.json (and its datalists/<name>.json mirror). Local file edit only (no server call) — pal_push to send the removal.",
        needsCtx: false,
        inputShape: { name: z.string().describe("The DataList name to delete.") },
        async run(ctx, { name } = {}) {
            let res;
            try { res = deleteDataList(ctx.workspaceDir, name); }
            catch (e) { return { ok: false, message: "REFUSED: " + e.message }; }
            return Object.assign(res, {
                ok: res.deleted,
                message: res.deleted
                    ? "Deleted DataList \"" + res.name + "\" from pal.json. pal_push to send the removal."
                    : "No DataList named \"" + res.name + "\" was found in pal.json — nothing to delete."
            });
        }
    },
    {
        name: "pal_pull",
        description: "Pull (sync) the pal from the server. New un-pushed local files are preserved. Refuses if it would overwrite locally-modified files or no pull baseline exists to check (force overrides; snapshot copies files to .palsync/snapshots first). clean:true mirrors the server exactly, deleting new local files too (needs force when any exist). Counts only, no per-file diff.",
        inputShape: {
            force: z.boolean().optional(),
            snapshot: z.boolean().optional(),
            clean: z.boolean().optional()
        },
        async run(ctx, { force = false, snapshot = false, clean = false } = {}) {
            // Reverse drift guard, per-file: changed/deleted server-tracked files (and pure
            // pal.json mutations) block the pull; NEW local files don't — sync preserves them.
            const d = diffWorkspace(ctx.record, ctx.workspaceDir);
            // No baseline + files already on disk: the guard below has nothing to compare against
            // and would let the pull overwrite anything. That is unknown, not clean — ask first.
            if (d.noBaseline && !force && !snapshot && listScopedFiles(ctx.workspaceDir).length) {
                return { pulled: false, refused: "no-baseline",
                    message: "REFUSED: this workspace has no recorded pull baseline, so palsync cannot tell whether the files on disk differ from the server — a pull would overwrite them with no way to see or undo it.\n" +
                        "Ask the user which they want:\n" +
                        "  - pal_pull with snapshot:true — copy the current files to .palsync/snapshots/ first, then pull (recommended; keeps a copy to compare against).\n" +
                        "  - pal_pull with force:true — pull without a copy.\n" +
                        "  - neither — leave the workspace untouched." };
            }
            let snap = null;
            if (snapshot && !(d.dirty && !force)) snap = snapshotWorkspace(ctx.workspaceDir, "pre-pull");
            const cleanBlocked = clean && !force && !d.dirty && d.added && d.added.length;
            if ((d.dirty && !force) || cleanBlocked) {
                return { pulled: false, refused: "local-changes", changed: d.changed, deleted: d.deleted, added: d.added,
                    message: "REFUSED: un-pushed local changes would be lost by this pull.\n" + describeDiff(d) +
                        "\npal_push first; or pal_merge to keep BOTH your changes and the server's where they don't collide; or pal_pull with force:true to discard your local changes." +
                        (clean ? " (clean:true deletes new local files too.)" : d.legacy ? "" : " (New local files are preserved either way.)") };
            }
            const cachedResolved = ctx.lifecycle && ctx.lifecycle.lockState && ctx.lifecycle.lockState.resolved;
            const { resolved, written, removed, preserved, serverPaths, repositoryPal } = await pull(ctx.session, ctx.record.palGuid, ctx.workspaceDir, { baseline: ctx.record.fileHashes || null, resolved: cachedResolved, clean });
            drift.adoptMarker(ctx.record, resolved.lastModifiedDate);
            refreshBaseline(ctx.record, ctx.workspaceDir, serverPaths);
            ctx.record.pulledAt = nowIso();
            await ctx.persist();
            return { pulled: true, files: written.base64.length, dataFiles: written.json.length, marker: resolved.lastModifiedDate,
                snapshot: snap, repositoryPal: repositoryPal || undefined,
                message: "Pulled " + ctx.record.palName + ": " + written.base64.length + " code files + " + written.json.length + " data/schema files. marker=" + resolved.lastModifiedDate +
                    (snap ? "\nSnapshot of the previous " + snap.files + " files: " + snap.dir + " — pal_diff with against:\"snapshot\" shows what this pull changed." : "") +
                    (removed.length ? "\nRemoved (deleted on server): " + removed.join(", ") : "") +
                    (preserved.length ? "\nPreserved local work:\n" + preserved.map(p => "   - " + p.rel + " — " + p.note).join("\n") : "") +
                    (repositoryPal ? "\n\n" + REPOSITORY_PULL_NOTE : "") };
        }
    },
    {
        name: "pal_merge",
        description: "Reconcile un-pushed LOCAL changes with SERVER changes since your last pull, keeping BOTH where they don't collide (3-way merge): yours-only stay, server-only are taken, a file BOTH changed is kept as YOURS with the server's beside it as <file>.server to combine by hand. Never overwrites your work silently. Use instead of force push/pull when both sides edited; a clean merge clears drift so pal_push isn't blocked.",
        inputShape: {},
        async run(ctx) {
            const res = await mergeWorkspace(ctx.session, ctx.record.palGuid, ctx.record, ctx.workspaceDir);
            if (ctx.lifecycle) ctx.lifecycle.onActivity();
            if (res.merged) {
                refreshBaseline(ctx.record, ctx.workspaceDir, res.serverPaths);
                ctx.record.pulledAt = nowIso();
                await ctx.persist();
            }
            return Object.assign(res, { message: formatMerge(res) });
        }
    },
    {
        name: "pal_push",
        description: "Push local changes after validating changed files and cross-file contracts. Validation errors cannot be bypassed; force:true handles server drift only. Warnings never block. Refuses locks unless the user supplies the exact typed override. Pre-existing errors in untouched files never block. When a response reports sourceControlEnabled:true, pass commitMessage (a concise what/why summary, recorded as \"Chip: <message>\") on pushes that complete a piece of work; omit it for exploratory pushes. It is ignored when source control is off.",
        // skipValidation is deliberately NOT in inputShape (the MCP layer strips unknown keys, so
        // agents cannot pass it). In the test-06 haiku run the agent read the "call pal_push with
        // skipValidation:true" hint in this tool's refusal message, decided the validator was
        // "overly cautious", and pushed past 9 real errors six times in a row. Agents fix errors.
        // run() still accepts it because the CLI's --skip-validation flag (human escape hatch)
        // calls run() directly, bypassing the MCP schema.
        inputShape: Object.assign({ force: z.boolean().optional(), confirmOverride: z.string().optional(), commitMessage: z.string().optional() }, diagnosticInputShape),
        async run(ctx, args = {}) {
            const { force = false, confirmOverride, skipValidation = false, commitMessage = null } = args;
            const palName = ctx.record.palName;
            const overrideLock = confirmOverride === overridePhrase(palName);
            // Reuse the pal identity ctx.lifecycle already resolved (at session start, or its
            // last acquire/release) instead of paying for push()'s own full account-walk resolve
            // on every single push — see push.js's header comment on `resolved`.
            const cachedResolved = ctx.lifecycle && ctx.lifecycle.lockState && ctx.lifecycle.lockState.resolved;
            // The developer can switch validation off per pal (Chip's title-bar slider). Read on every
            // push so the change applies mid-session. This is a human setting, never an agent argument.
            const validationOff = validationSwitch.isOff(ctx.record.palGuid);
            const res = await push(ctx.session, ctx.record, ctx.workspaceDir, { force: !!force, overrideLock, skipValidation: !!skipValidation || validationOff, commitMessage, resolved: cachedResolved });
            // Pre-push lint refusal: errors found, push not attempted.
            if (res.refused === "validation") {
                const source = Object.assign({ ok: false, cacheHits: null, cacheMisses: null }, res.lint);
                const projection = pushEnvelopeProjection(source);
                return Object.assign({ pushed: false, refused: "validation" },
                    envelopeFields(ctx.workspaceDir, "pal_push", source, args, projection));
            }
            if (res.pushed) {
                ctx.pushRefusalStreak = null;
                refreshBaseline(ctx.record, ctx.workspaceDir, res.serverPaths);
                await ctx.persist();
                ctx.renderViewportEvidence = {};
                // Surface any pre-push WARNINGS even on success (errors can't reach here unless
                // skipValidation forced past them — say so loudly).
                const warnBlock = res.lint && res.lint.warnings > 0
                    ? "\n\n⚠ Code warnings (fix each warning or state why it is safe):\n" + formatLint(res.lint, { context: "validate" })
                    : "";
                const skippedBlock = res.skippedValidation
                    ? (validationOff
                        ? "\n\n⚠ Push validation is switched OFF for this pal by the developer, so this push went past " + res.lint.errors + " validation ERROR(s). The server is the authority: report any server errors below, and tell the developer these were not fixed:\n"
                        : "\n\n⚠ You pushed past " + res.lint.errors + " validation ERROR(s) with skipValidation — the pal may not compile/render in PalBuilder:\n") + formatLint(res.lint, { context: "validate" })
                    : "";
                const webBlock = res.webRegistered
                    ? "\n\n🌐 Web workflow registered: \"" + res.webRegistered + "\". Run pal_pull to sync pal.json."
                    : "";
                const consoleBlock = res.consoleRegistered
                    ? "\n\nConsole workflow registered: \"" + res.consoleRegistered + "\". Run pal_pull to sync pal.json."
                    : "";
                const folderBlock = res.prunedFolders && res.prunedFolders.length
                    ? "\n\nPruned phantom folder registrations:\n" +
                      res.prunedFolders.map(f => "   - " + f.folderType + "/" + f.name + " (" + f.reason + ")").join("\n")
                    : "";
                const commitBlock = res.commitMessage
                    ? "\n\n📝 Recorded as a commit: \"" + res.commitMessage + "\""
                    : "";
                const serverFindingList = serverFindings(res.validation, true);
                const serverFindingSet = new Set(serverFindingList);
                const findings = (res.lint && res.lint.findings || [])
                    .concat(serverFindingList, pushVisibilityFindings(res));
                // The push itself succeeded, but server-reported errors mean the pal cannot run.
                const serverErrors = findings.filter(f => f.severity === "error" && serverFindingSet.has(f));
                const serverErrorBlock = serverErrors.length
                    ? "\n\n✖ Files were saved (no push retry needed), but the server reports the pal cannot run until these errors are fixed:\n" +
                      [...new Set(serverErrors.map(f => "   - " + (f.file ? f.file + ": " : "") + f.message))].join("\n")
                    : "";
                const source = Object.assign({}, res, {
                    ok: serverErrors.length === 0,
                    filesChecked: res.lint ? res.lint.filesChecked : null,
                    findings,
                    debug: [serverErrorBlock.trim(), folderBlock, skippedBlock, warnBlock, webBlock, consoleBlock, commitBlock].filter(Boolean).join("\n") || null
                });
                const projection = pushEnvelopeProjection(source);
                const out = Object.assign({
                    pushed: true,
                    forced: !!res.forced,
                    filesPushed: res.filesPushed,
                    newMarker: res.newMarker,
                    webRegistered: res.webRegistered || null,
                    consoleRegistered: res.consoleRegistered || null,
                    sourceControlEnabled: res.sourceControlEnabled,
                    commitMessage: res.commitMessage || null
                }, envelopeFields(ctx.workspaceDir, "pal_push", source, args, projection,
                    { sourceControlEnabled: res.sourceControlEnabled }));
                out.evidenceRecorded = appendToolEvidence(ctx.workspaceDir, {
                    tool: "pal_push",
                    palGuid: ctx.record.palGuid,
                    marker: ctx.record.lastModifiedDate,
                    sessionId: evidenceSessionId(ctx)
                });
                if (res.repositoryItems !== undefined) out.message += "\n\nRepository pal: pushed " + res.repositoryItems + " file change(s) (" + res.filesPushed +
                    " carrying content). Files you did not edit, including placeholders never downloaded, were left untouched on the server.";
                if (!out.evidenceRecorded) out.message +=
                    "\n\n⚠ Push succeeded, but eval evidence persistence failed. " +
                    "This successful push will not be recorded by eval telemetry.";
                return out;
            }
            if (res.refused === "drift") {
                return Object.assign(res, {
                    message: "REFUSED (drift): the server was saved after your last pull.\n" +
                        "  your marker  : " + res.storedMarker + "\n" +
                        "  server marker: " + res.liveMarker + "\n" +
                        "  last edited by: " + res.lastEditUser + " at " + res.lastEditDate + "\n" +
                        "Run pal_pull to reconcile, or pal_push with force:true to overwrite."
                });
            }
            if (res.refused === "repository-no-baseline") {
                return Object.assign(res, {
                    message: "REFUSED (repository pal, no baseline): " + res.reason +
                        "\npalsync still holds the pal lock; run pal_unlock before opening it in PalBuilder."
                });
            }
            // lock-blocked refusals (gui-lock-self / gui-lock-other / override-disabled / unknown-holder)
            if (["gui-lock-self", "gui-lock-other", "override-disabled", "unknown-holder"].includes(res.refused)) {
                return Object.assign(res, { message: withOverrideGate("REFUSED: " + blockedMessage(res.refused, res, palName), confirmOverride, palName) });
            }
            // Server REJECTED the save (it ran the lint + lock + drift, then the server said no).
            // Show the server's validation notes — this is the real reason (e.g. a tag the server
            // doesn't allow), not a generic failure.
            if (res.refused === "save-rejected") {
                // Retry-loop breaker: an eval run burned 52 pushes against the byte-identical
                // server rejection (reports/2026-07-18 deepseek run, finding #3). Track the
                // normalized rejection per session; on the 2nd identical one, tell the agent to
                // STOP pushing and change its hypothesis instead of iterating blind.
                const sig = JSON.stringify(res.validation == null ? null : res.validation);
                const prior = ctx.pushRefusalStreak;
                ctx.pushRefusalStreak = (prior && prior.sig === sig)
                    ? { sig, count: prior.count + 1 } : { sig, count: 1 };
                const streak = ctx.pushRefusalStreak.count;
                const repeatBlock = streak >= 2
                    ? "REPEATED FAILURE: the server rejected this push with the IDENTICAL response " +
                      streak + " times in a row. Your last change did not address the real cause — " +
                      "do NOT push again until you have a NEW root-cause hypothesis. Next steps: " +
                      "re-read the rejection notes above literally; run pal_validate; check the " +
                      "pal.json entry shape for every file this push adds (each entry needs its " +
                      "\"string\", \"name\", and \"filename\"); compare against a working entry of " +
                      "the same type."
                    : null;
                const source = Object.assign({}, res, {
                    ok: false,
                    filesChecked: null,
                    findings: serverFindings(res.validation, false).concat(repeatBlock ? [{
                        severity: "error", code: "repeatedPushRefusal", message: repeatBlock
                    }] : []),
                    debug: repeatBlock
                });
                const projection = pushEnvelopeProjection(source);
                return Object.assign({ pushed: false, refused: "save-rejected" },
                    envelopeFields(ctx.workspaceDir, "pal_push", source, args, projection,
                        { sourceControlEnabled: res.sourceControlEnabled }));
            }
            return Object.assign(res, { message: "Push failed: " + (res.reason || res.refused || "unknown") });
        }
    },
    {
        name: "pal_lock",
        description: "Acquire the pal lock. Reports the real holder (from teamInfo) when blocked; override is high-friction and typed.",
        inputShape: { confirmOverride: z.string().optional() },
        async run(ctx, { confirmOverride } = {}) {
            const palName = ctx.record.palName;
            // Route through the lifecycle (not core/lock directly) so an explicit pal_lock clears
            // a prior pal_unlock's userReleased flag and restarts the idle timer.
            let lk = await ctx.lifecycle.acquire({ force: false });
            if (lk.acquired) return { locked: true, byUs: true, message: "Lock held by you" + (lk.reclaimed ? " (reclaimed)" : "") + "." };
            // blocked — if the user typed the exact override phrase, attempt force (currently dormant).
            if (confirmOverride === overridePhrase(palName)) {
                lk = await ctx.lifecycle.acquire({ force: true });
                if (lk.acquired) return { locked: true, byUs: true, forced: true, message: "Lock force-acquired." };
            }
            return { locked: false, blocked: lk.blocked, holder: lk.holder, since: lk.since,
                message: withOverrideGate(blockedMessage(lk.blocked, lk, palName), confirmOverride, palName) };
        }
    },
    {
        name: "pal_unlock",
        description: "Release palsync's lock. Cannot release a PalBuilder checkout — that must be released in PalBuilder.",
        inputShape: {},
        async run(ctx) {
            if (ctx.session.lockInfo) {
                // userRequested: an explicit unlock must stick — tool activity won't re-acquire
                // past it (only an explicit pal_lock re-arms the lifecycle).
                const rel = await ctx.lifecycle.release("user-request", { userRequested: true });
                return { unlocked: rel.released, message: rel.released ? "Lock released." : "No lock held." };
            }
            const st = await lock.statusByGuid(ctx.session, ctx.record.palGuid);
            if (st.locked && st.kind === "gui") {
                return { unlocked: false, message: (st.byUs ? "You hold \"" + ctx.record.palName + "\" as a PalBuilder checkout" : "Locked by " + st.holder) +
                    " — release it in PalBuilder; palsync can't unlock a PalBuilder lock." };
            }
            return { unlocked: false, message: "No palsync lock to release." };
        }
    },
    {
        name: "pal_otp_login",
        description: "After a tool says \"OTP Code Required\": ask the user for their current one-time code, then call this once with it, then retry the tool. Never guess or reuse a code; a wrong code counts toward account lockout.",
        // Runs BEFORE any session exists (the session is what's missing), so it must not resolve ctx.
        needsCtx: false,
        inputShape: { code: z.string().describe("The user's current one-time code (digits only).") },
        async run(ctx, { code } = {}) {
            const palsyncfile = require("../core/palsyncfile");
            const { resolvePassword, credentialError } = require("../auth/credentialStore");
            const { authenticate } = require("../core/session");
            const record = await palsyncfile.read(ctx.workspaceDir);
            const { password } = resolvePassword(record.cloudUrl, record.username);
            if (!password) return { toolError: true, message: credentialError(record.cloudUrl, record.username).message };
            try {
                // Stores the resulting server session in the OS keychain (shared by every process).
                // The code itself is never logged, stored, or echoed back.
                await authenticate(record.cloudUrl, record.username, password, { otpCode: String(code || "").trim() });
            } catch (err) {
                const m = err && err.message ? err.message : String(err);
                if (err && err.code === "OTP_FAILED") {
                    return { toolError: true, message: m + " Do not retry on your own — tell the user the code was rejected and let them decide, since each wrong code counts toward lockout." };
                }
                return { toolError: true, message: m };
            }
            return { loggedIn: true, message: "One-time code accepted for " + record.username + " @ " + record.cloudUrl + ". Retry the tool that needed it." };
        }
    },
    {
        name: "pal_dataset_query",
        description: "Query a bounded page of dataset rows from the current Pal (read-only). Validates dataset and columns against the local pal.json before the server call. Uses the dedicated QUERY_DATASET operation only. Returns totalRecords for the filter; use limit:1 when you only need a count. To wait for a background job, use pal_exercise waitFor, not repeated queries.",
        needsLock: false,
        inputShape: {
            dataset: z.string().describe("Dataset name as defined in pal.json."),
            startRecord: z.number().int().min(0).optional().describe("Zero-based start row (default 0)."),
            limit: z.number().int().min(1).max(100).optional().describe("Max rows to return (1-100, default 20)."),
            mode: z.enum(["AND", "OR"]).optional().describe("Top-level filter mode for conditions (default AND)."),
            conditions: z.array(z.object({
                column: z.string(),
                operator: z.enum(["NULL", "NOT_NULL", "EQUAL", "NOT_EQUAL", "GREATER_THAN", "LESS_THAN", "GREATER_THAN_EQUAL", "LESS_THAN_EQUAL", "BETWEEN", "LIKE", "NOT_LIKE"]),
                value1: z.string().optional(),
                value2: z.string().optional()
            })).optional().describe("Flat filter conditions using the vendored operator vocabulary."),
            orderBy: z.array(z.object({
                column: z.string(),
                order: z.enum(["ASC", "DESC", "NATURAL"]).optional()
            })).optional().describe("Column ordering.")
        },
        async run(ctx, args = {}) {
            // This tool is structurally read-only: it never acquires a lock, never writes
            // usage/evidence/work-history, and never persists returned dataset values.
            const result = await executeDatasetQuery(ctx.workspaceDir, ctx.session, ctx.record.palGuid, args,
                () => resolvePalForRead(ctx));
            if (!result.ok) {
                const out = { ok: false, error: result.error, message: result.error };
                if (datasetQueryToolError(result)) out.toolError = true;
                return out;
            }
            const note = result.truncated ? " (truncated to fit response cap)" : "";
            const rowsJson = stableStringify(result.rows, 2);
            const message = "Dataset " + JSON.stringify(args.dataset) + ": " + result.rows.length + " row(s) returned, totalRecords=" + result.totalRecords + note + "\n\n" + rowsJson;
            return {
                ok: true,
                dataset: args.dataset,
                rows: result.rows,
                totalRecords: result.totalRecords,
                truncated: !!result.truncated,
                message,
                content: [{ type: "text", text: message }]
            };
        }
    },
];

// MCP clients use these hints for presentation and confirmation UX. They are deliberately
// metadata only; the tool implementations remain the authority for safety and idempotency.
const TOOL_HINTS = {
    pal_context: ["Load PalSync context", { readOnlyHint: true, destructiveHint: false, idempotentHint: true }],
    pal_stats: ["Report PalSync session stats", { readOnlyHint: true, destructiveHint: false, idempotentHint: true }],
    pal_impact: ["Inspect local structural impact", { readOnlyHint: true, destructiveHint: false, idempotentHint: true }],
    pal_resources: ["Refresh chain resources", { readOnlyHint: false, destructiveHint: false, idempotentHint: true }],
    pal_repo_fetch: ["Fetch repository file", { readOnlyHint: false, destructiveHint: false, idempotentHint: true }],
    pal_ast: ["Search and rewrite code structure", { readOnlyHint: false, destructiveHint: true, idempotentHint: false }],
    pal_status: ["Report pal status", { readOnlyHint: true, destructiveHint: false, idempotentHint: true }],
    pal_diff: ["Compare pal files", { readOnlyHint: true, destructiveHint: false, idempotentHint: true }],
    pal_validate: ["Validate pal code", { readOnlyHint: true, destructiveHint: false, idempotentHint: true }],
    pal_testing: ["Toggle automated testing", { readOnlyHint: true, destructiveHint: false, idempotentHint: true }],
    pal_test: ["Compile workflow on server", { readOnlyHint: true, destructiveHint: false, idempotentHint: true }],
    pal_tunnel_test: ["Test tunnel workflow", { readOnlyHint: false, destructiveHint: false, idempotentHint: true }],
    pal_debug: ["Read server debug output", { readOnlyHint: true, destructiveHint: false, idempotentHint: true }],
    pal_preview: ["Preview rendered pal", { readOnlyHint: true, destructiveHint: false, idempotentHint: true }],
    pal_fetch: ["Fetch rendered web page", { readOnlyHint: true, destructiveHint: false, idempotentHint: true }],
    pal_screenshot: ["Capture rendered pal screen", { readOnlyHint: false, destructiveHint: true, idempotentHint: false }],
    pal_exercise: ["Exercise pal behavior", { readOnlyHint: false, destructiveHint: false, idempotentHint: false }],
    pal_seo_audit: ["Audit web page SEO", { readOnlyHint: true, destructiveHint: false, idempotentHint: true }],
    // drift mode snapshot writes the baseline file; every other check only reads.
    pal_seo_check: ["Check local SEO source", { readOnlyHint: false, destructiveHint: false, idempotentHint: true }],
    pal_goal_lint: ["Lint pal goal", { readOnlyHint: true, destructiveHint: false, idempotentHint: true }],
    pal_capture_baseline: ["Capture approved regression baseline", { readOnlyHint: false, destructiveHint: false, idempotentHint: false }],
    pal_regression: ["Run regression check", { readOnlyHint: true, destructiveHint: false, idempotentHint: true }],
    pal_pull: ["Pull pal changes", { readOnlyHint: false, destructiveHint: true, idempotentHint: false }],
    pal_merge: ["Merge pal changes", { readOnlyHint: false, destructiveHint: true, idempotentHint: false }],
    pal_push: ["Push pal changes", { readOnlyHint: false, destructiveHint: true, idempotentHint: false }],
    pal_lock: ["Acquire pal lock", { readOnlyHint: false, destructiveHint: false, idempotentHint: true }],
    pal_unlock: ["Release pal lock", { readOnlyHint: false, destructiveHint: false, idempotentHint: true }],
    pal_otp_login: ["Sign in with one-time code", { readOnlyHint: false, destructiveHint: false, idempotentHint: false }],
    // Safe sync is additive, but recreate:true can drop every row, so the tool as a whole is
    // destructive and clients should present a confirmation affordance.
    pal_sync_datasets: ["Synchronize pal datasets", { readOnlyHint: false, destructiveHint: true, idempotentHint: false }],
    pal_dataset_query: ["Query dataset rows", { readOnlyHint: true, destructiveHint: false, idempotentHint: true }],
    pal_data_set: ["Set pal Data map", { readOnlyHint: false, destructiveHint: false, idempotentHint: true }],
    pal_data_delete: ["Delete pal Data map", { readOnlyHint: false, destructiveHint: true, idempotentHint: true }],
    pal_datalist_set: ["Set pal DataList", { readOnlyHint: false, destructiveHint: false, idempotentHint: true }],
    pal_datalist_delete: ["Delete pal DataList", { readOnlyHint: false, destructiveHint: true, idempotentHint: true }]
};
for (const tool of TOOLS) {
    const hint = TOOL_HINTS[tool.name];
    if (hint) { tool.title = hint[0]; tool.annotations = hint[1]; }
}

function safeTestResult(result) {
    const safe = Object.assign({}, result);
    delete safe._previewUrl;
    delete safe.rawToken;
    return safe;
}

module.exports = { TOOLS, serverFindings, ensureFreshStart, overridePhrase, blockedMessage, formatExpect, formatValidation, isBenignServerNote,
    htmlRegionResult, recordScreenshotEvidence, screenshotEvidenceIdentity, safeTestResult, formatPushValidationRefusal, seoEnvelopeResults, lighthouseEnvelopeField,
    pushVisibilityFindings, testEnvelopeFindings, datasetSaveFindings, testEnvelopeProjection,
    seoEnvelopeProjection, pushEnvelopeProjection, testActionFields, failureLineSummary, addExpectContext,
    expectBodyBlock, debugHasDiagnosticLines, debugFailed, screenshotEnvelopeProjection, testPreviewStatus,
    cappedFailureDebug };
