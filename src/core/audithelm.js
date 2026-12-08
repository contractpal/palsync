"use strict";
// AuditHelm bridge: a small client for the AuditHelm console web service (workflows/api.js in the
// AuditHelm pal). Every call is one POST to the CloudPiston web service endpoint with HTTP Basic
// Auth (the web service login) and a JSON body {action, apiKey, ...params}; the apiKey picks the
// workspace. Secrets come from the environment, the OS keychain (`palsync audithelm login`), or the
// workspace's palsync login, and never appear in a message or error.
const credentials = require("./audithelmCredentials");

const DEFAULT_ENDPOINT = "https://secure.cloudpiston.com/cpservice/PAL-SE-1A2241C6B27-7F29B6DB";
const DEFAULT_TIMEOUT_MS = 30000;
// getKeywordMetrics can run two DataForSEO live requests (Google Ads volume + Labs difficulty) in one
// pal call, so it gets a longer timeout without changing the default for every other call.
const KEYWORD_METRICS_TIMEOUT_MS = 90000;
// getKeywordIdeas can run several paid DataForSEO requests (Google Ads ideas, Labs ranked keywords,
// Labs intersections) in one pal call, so it gets an even longer timeout.
const KEYWORD_IDEAS_TIMEOUT_MS = 120000;
const KEYWORD_LIMIT = 1000;
const SEED_LIMIT = 20;
const KEYWORD_IDEA_MODES = ["seeds", "site", "competitor_ranked", "gap"];

// AuditHelm's fixed error vocabulary (api.js agentError).
const ERROR_HINTS = {
    invalid_api_key: "AuditHelm rejected the API key (invalid_api_key). Set AUDITHELM_API_KEY to the workspace's current ahk_ key (Settings > Integrations); a new key replaces the old one. If the same key works on some calls and fails on others, the AuditHelm server is at fault, not the key.",
    bad_request: "AuditHelm could not read the request (bad_request). The detail names the cause; report it to the AuditHelm owner.",
    server_error: "AuditHelm failed internally before it could check the API key (server_error). Retry later; report it if it repeats.",
    unknown_action: "AuditHelm did not perform the action (unknown_action). The deployed AuditHelm may not have this action yet, a value (status, assignee) was invalid, or the server failed internally.",
    not_found: "AuditHelm found no such record in this workspace (not_found). Check the id with audithelm_clients or the findings list.",
    check_already_running: "A check is already running or queued for this client (check_already_running).",
    keyword_cap: "At most 1,000 keywords per call (keyword_cap). Split the list into batches.",
    bad_keyword: "A keyword is invalid (bad_keyword): max 80 characters and 10 words; the message names it.",
    bad_mode: "mode must be seeds, site, competitor_ranked, or gap (bad_mode).",
    bad_domain: "domain/competitorDomain must be a host like example.com (bad_domain).",
    seed_cap: "1-20 seeds per call (seed_cap).",
    bad_location: "Unknown location (bad_location). Use a Google Ads location name like \"Utah\" or \"Provo,Utah,United States\", or a location code.",
    spend_cap_client: "This client's monthly keyword spend cap is reached (spend_cap_client). Raise clients.keywordMetricsMonthlyCapUsd or wait for next month.",
    spend_cap_workspace: "The workspace's monthly DataForSEO cap is reached (spend_cap_workspace). Raise the workspace cap or wait for next month.",
    provider_error: "DataForSEO failed (provider_error). Retry later; cached rows cost nothing.",
    not_configured: "AuditHelm has no DataForSEO credentials for keyword metrics (not_configured). Set the pal settings DataForSeoApiLogin and DataForSeoApiPassword."
};

// libs/console/findings.js FINDING_STATUSES and its isActive() set.
const FINDING_STATUSES = ["Open", "In progress", "Awaiting client", "Awaiting platform", "Resolved", "Dismissed"];
const ACTIVE_FINDING_STATUSES = ["Open", "In progress", "Awaiting client", "Awaiting platform"];
// crawl.js outcomes: only needs_attention is a failure; healthy, not_evaluated, not_applicable are not.
const PASSING_OUTCOMES = ["healthy", "not_applicable"];
const TOP_ROWS = 10;
// Striking-distance upside: estimated extra clicks if the query reached about position 3.
// 0.10 is a rough position-3 organic CTR; it ranks opportunities, it is not a forecast.
const TARGET_CTR = 0.10;

class AuditHelmError extends Error {
    constructor(code, message, extra = {}) {
        super(message);
        this.name = "AuditHelmError";
        this.code = code;
        Object.assign(this, extra);
    }
}

function workspaceOf(env, workspaceDir) {
    return workspaceDir || env.PALSYNC_WORKSPACE || process.cwd();
}

// Resolution order per value: env var, then the saved keychain value (`palsync audithelm login`),
// then, for user/pass only and only when neither is set above, the workspace's palsync
// CloudPiston login (.palsync.json username + resolvePassword). Never throws: a keychain with no
// backend counts as "nothing saved". config.sources names where each value came from, never the
// value. Options are injectable for tests: keychain, resolvePassword, workspaceDir.
function audithelmConfig(env = process.env, { workspaceDir, keychain, resolvePassword } = {}) {
    const fromEnv = {
        endpoint: env.AUDITHELM_ENDPOINT || "",
        user: env.AUDITHELM_CP_USER || "",
        pass: env.AUDITHELM_CP_PASS || "",
        apiKey: env.AUDITHELM_API_KEY || ""
    };
    const needsSaved = Object.keys(fromEnv).some(k => !fromEnv[k]);
    const saved = needsSaved ? credentials.readSaved({ keychain }) : { values: {}, error: null };
    const config = { endpoint: "", user: "", pass: "", apiKey: "" };
    const sources = {};
    for (const key of Object.keys(config)) {
        if (fromEnv[key]) { config[key] = fromEnv[key]; sources[key] = "env"; }
        else if (saved.values[key]) { config[key] = saved.values[key]; sources[key] = "keychain"; }
        else sources[key] = "missing";
    }
    if (!config.endpoint) { config.endpoint = DEFAULT_ENDPOINT; sources.endpoint = "default"; }
    if (!config.user && !config.pass) {
        const login = credentials.readPalsyncLogin(workspaceOf(env, workspaceDir));
        if (login) {
            let password = null;
            try {
                const resolve = resolvePassword || require("../auth/credentialStore").resolvePassword;
                password = resolve(login.cloudUrl, login.username, { env }).password;
            } catch (e) { password = null; }
            if (password) {
                config.user = login.username;
                config.pass = password;
                sources.user = "palsync-login";
                sources.pass = "palsync-login";
            }
        }
    }
    config.sources = sources;
    config.keychainError = saved.error;
    config.missing = [["user", "AUDITHELM_CP_USER"], ["pass", "AUDITHELM_CP_PASS"], ["apiKey", "AUDITHELM_API_KEY"]]
        .filter(([key]) => !config[key]).map(([, name]) => name);
    return config;
}

function isConfigured(env = process.env, options = {}) {
    return audithelmConfig(env, options).missing.length === 0;
}

// The explicit clientId, else the workspace's linked one (.palsync/audithelm.json).
function resolveClientId(value, workspaceDir) {
    if (value != null && String(value).trim() !== "") return value;
    const link = credentials.readLink(workspaceDir || process.env.PALSYNC_WORKSPACE || process.cwd());
    if (link) return link.clientId;
    throw new AuditHelmError("invalid_input", "No clientId given and no AuditHelm client is linked to this workspace. " +
        "Pass a clientId, or link one with `palsync audithelm link <clientId>` or `palsync audithelm link --domain <host>`.");
}

function errorResult(err) {
    return { ok: false, error: err.code || "error", message: err.message, action: err.action };
}

function createClient({ config = audithelmConfig(), fetchImpl = globalThis.fetch, timeoutMs: defaultTimeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    async function call(action, params = {}, options = {}) {
        if (config.missing && config.missing.length) {
            throw new AuditHelmError("not_configured", "AuditHelm is not configured: set " + config.missing.join(", ") + ", or run `palsync audithelm login`.", { action });
        }
        const timeoutMs = options.timeoutMs || defaultTimeoutMs;
        const body = Object.assign({}, params, { action, apiKey: config.apiKey });
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let res;
        try {
            res = await fetchImpl(config.endpoint, {
                method: "POST",
                headers: {
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                    "Authorization": "Basic " + Buffer.from(config.user + ":" + config.pass).toString("base64")
                },
                body: JSON.stringify(body),
                signal: controller.signal
            });
        } catch (e) {
            const reason = e && e.name === "AbortError" ? "timed out after " + timeoutMs + " ms" : "network error";
            throw new AuditHelmError("network_error", "AuditHelm " + action + " failed: " + reason + ".", { action });
        } finally {
            clearTimeout(timer);
        }
        if (res.status === 401 || res.status === 403) {
            throw new AuditHelmError("auth_failed", "The CloudPiston web service refused the login (HTTP " + res.status + "). Check AUDITHELM_CP_USER and AUDITHELM_CP_PASS (or the user/pass saved by `palsync audithelm login`).", { action, status: res.status });
        }
        const text = await res.text();
        let json = null;
        try { json = JSON.parse(text); } catch (e) { json = null; }
        if (!json || typeof json !== "object") {
            throw new AuditHelmError("bad_response", "AuditHelm " + action + " returned HTTP " + res.status + " without a JSON body.", { action, status: res.status });
        }
        if (json.ok !== true) {
            const code = typeof json.error === "string" && json.error ? json.error : "bad_response";
            const hint = ERROR_HINTS[code] || ("AuditHelm " + action + " failed (" + code + ").");
            // Some actions add a detail (e.g. which keyword is invalid); keep it after the fixed hint.
            const detail = typeof json.message === "string" && json.message ? " Detail: " + json.message : "";
            throw new AuditHelmError(code, hint + detail, { action, status: res.status });
        }
        return json;
    }

    return {
        call,
        clients: () => call("listClients"),
        crawlPages: clientId => call("getCrawlPages", { clientId: idParam(clientId, "clientId") }),
        dataForSeo: clientId => call("getDataForSeo", { clientId: idParam(clientId, "clientId") }),
        keywordMetrics: (clientId, opts) => keywordMetrics(call, clientId, opts),
        keywordIdeas: (clientId, opts) => keywordIdeas(call, clientId, opts),
        triage: (clientId, opts) => triage(call, clientId, opts),
        strikingDistance: (clientId, opts) => strikingDistance(call, clientId, opts),
        updateFinding: args => updateFinding(call, args),
        recheck: clientId => recheck(call, clientId),
        linkChecks: (clientId, opts) => linkChecks(call, clientId, opts),
        pageFacts: (clientId, opts) => pageFacts(call, clientId, opts),
        requirements: reqIds => requirements(call, reqIds)
    };
}

// The fix-data actions (getLinkChecks, getPageFacts, getRequirements) and getKeywordMetrics /
// getKeywordIdeas are newer than some deployed AuditHelm pals. AuditHelm also answers unknown_action
// for a rejected input value or an internal failure, so the message names both causes and the call.
const CONTEXT_KEYS = ["mode", "domain", "competitorDomain", "location", "language", "limit", "minVolume", "url"];

function callContext(params) {
    const parts = [];
    for (const key of CONTEXT_KEYS) {
        if (params && params[key] != null && params[key] !== "") parts.push(key + "=" + params[key]);
    }
    if (params && Array.isArray(params.seeds)) parts.push("seeds=" + params.seeds.length);
    if (params && Array.isArray(params.keywords)) parts.push("keywords=" + params.keywords.length);
    return parts.join(", ");
}

async function newAction(call, action, params, options) {
    try {
        return await call(action, params, options);
    } catch (e) {
        if (e && e.code === "unknown_action") {
            const context = callContext(params);
            throw new AuditHelmError("unknown_action", "AuditHelm answered unknown_action for " + action +
                (context ? " (" + context + ")" : "") +
                ". Either the deployed AuditHelm pal is older and does not have this action, or AuditHelm rejected an input value or failed internally. " +
                "If other calls to this action work, check the inputs (domain, seed count) and retry; update the AuditHelm pal only if every call fails.",
                { action, status: e.status });
        }
        throw e;
    }
}

// A link row is broken when its state is not OK-like or its HTTP status is 400 or more.
const OK_LINK_STATES = ["ok", "healthy", "pass", "passed", "success"];

function isBrokenLink(row) {
    const state = String(row && row.state != null ? row.state : "").trim().toLowerCase();
    return !OK_LINK_STATES.includes(state) || num(row && row.statusCode) >= 400;
}

async function linkChecks(call, clientId, { brokenOnly = true } = {}) {
    const res = await newAction(call, "getLinkChecks", { clientId: idParam(clientId, "clientId") });
    const links = Array.isArray(res.links) ? res.links : [];
    const shown = brokenOnly ? links.filter(isBrokenLink) : links;
    return Object.assign({}, res, { count: shown.length, totalLinks: links.length, brokenOnly: !!brokenOnly, links: shown });
}

function sameUrl(a, b) {
    const strip = u => String(u == null ? "" : u).trim().replace(/\/+$/, "");
    return strip(a) === strip(b);
}

async function pageFacts(call, clientId, { url } = {}) {
    const res = await newAction(call, "getPageFacts", { clientId: idParam(clientId, "clientId") });
    const pages = Array.isArray(res.pages) ? res.pages : [];
    if (url == null || String(url).trim() === "") return res;
    const shown = pages.filter(p => sameUrl(p.pageUrl, url));
    return Object.assign({}, res, { count: shown.length, url: String(url), pages: shown });
}

async function requirements(call, reqIds) {
    const list = (Array.isArray(reqIds) ? reqIds : String(reqIds == null ? "" : reqIds).split(","))
        .map(id => String(id).trim()).filter(Boolean);
    return newAction(call, "getRequirements", list.length ? { reqIds: list.join(",") } : {});
}

// Keywords and seeds go as a JSON array: a value may contain a comma. The pal validates each value;
// only the count is refused here, before any paid request.
function stringList(value) {
    return (Array.isArray(value) ? value : [value])
        .map(k => String(k == null ? "" : k).trim())
        .filter(Boolean);
}

function keywordList(value) {
    const list = stringList(value);
    if (!list.length) throw new AuditHelmError("invalid_input", "Give at least one keyword.");
    if (list.length > KEYWORD_LIMIT) {
        throw new AuditHelmError("keyword_cap", "At most " + KEYWORD_LIMIT + " keywords per call; got " + list.length + ".");
    }
    return list;
}

function seedList(value) {
    const list = stringList(value);
    if (!list.length) throw new AuditHelmError("invalid_input", "Give at least one seed keyword for mode seeds.");
    if (list.length > SEED_LIMIT) {
        throw new AuditHelmError("seed_cap", "At most " + SEED_LIMIT + " seeds per call; got " + list.length + ".");
    }
    return list;
}

async function keywordMetrics(call, clientId, opts = {}) {
    const params = { clientId: idParam(clientId, "clientId"), keywords: keywordList(opts.keywords) };
    for (const key of ["location", "language"]) {
        const value = opts[key] == null ? "" : String(opts[key]).trim();
        if (value) params[key] = value;
    }
    if (opts.refresh != null) params.refresh = !!opts.refresh;
    return newAction(call, "getKeywordMetrics", params, { timeoutMs: KEYWORD_METRICS_TIMEOUT_MS });
}

async function keywordIdeas(call, clientId, opts = {}) {
    const mode = String(opts.mode == null ? "" : opts.mode).trim();
    if (!KEYWORD_IDEA_MODES.includes(mode)) throw new AuditHelmError("bad_mode", ERROR_HINTS.bad_mode);
    const params = { clientId: idParam(clientId, "clientId"), mode };
    if (mode === "seeds") {
        params.seeds = seedList(opts.seeds);
    } else if (mode === "site") {
        const domain = opts.domain == null ? "" : String(opts.domain).trim();
        if (domain) params.domain = domain;
    } else if (mode === "competitor_ranked") {
        const domain = opts.domain == null ? "" : String(opts.domain).trim();
        if (!domain) throw new AuditHelmError("bad_domain", "domain is required for mode competitor_ranked. " + ERROR_HINTS.bad_domain);
        params.domain = domain;
    } else if (mode === "gap") {
        const competitorDomain = opts.competitorDomain == null ? "" : String(opts.competitorDomain).trim();
        if (!competitorDomain) throw new AuditHelmError("bad_domain", "competitorDomain is required for mode gap. " + ERROR_HINTS.bad_domain);
        params.competitorDomain = competitorDomain;
    }
    for (const key of ["location", "language"]) {
        const value = opts[key] == null ? "" : String(opts[key]).trim();
        if (value) params[key] = value;
    }
    if (opts.limit != null) {
        const limit = Number(opts.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > KEYWORD_LIMIT) {
            throw new AuditHelmError("invalid_input", "limit must be an integer from 1 to " + KEYWORD_LIMIT + ".");
        }
        params.limit = limit;
    }
    if (opts.minVolume != null) {
        const minVolume = Number(opts.minVolume);
        if (!Number.isFinite(minVolume) || minVolume < 0) throw new AuditHelmError("invalid_input", "minVolume must be a non-negative number.");
        params.minVolume = minVolume;
    }
    if (opts.refresh != null) params.refresh = !!opts.refresh;
    return newAction(call, "getKeywordIdeas", params, { timeoutMs: KEYWORD_IDEAS_TIMEOUT_MS });
}

// api.js reads ids as text; send a clean integer string and refuse anything else locally.
function idParam(value, name) {
    const text = String(value == null ? "" : value).trim();
    if (!/^[1-9][0-9]*$/.test(text)) {
        throw new AuditHelmError("invalid_input", name + " must be a positive integer.");
    }
    return text;
}

function num(value) {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
}

// gsc.js stores sample rows as {label, clicks, impressions, ctr, position} with string numbers.
function sampleRows(sample) {
    const rows = sample && Array.isArray(sample.rows) ? sample.rows : [];
    return rows.map(row => ({
        label: String(row.label == null ? "" : row.label),
        clicks: num(row.clicks),
        impressions: num(row.impressions),
        ctr: num(row.ctr),
        position: num(row.position)
    }));
}

// gsc.js stores the paired query/page sample as a bare list of {query, page, clicks, impressions,
// ctr, position} with string numbers. Older snapshots and CSV imports have an empty list.
function queryPageRows(sample) {
    const rows = Array.isArray(sample) ? sample : (sample && Array.isArray(sample.rows) ? sample.rows : []);
    return rows.map(row => ({
        query: String(row.query == null ? "" : row.query),
        page: String(row.page == null ? "" : row.page),
        clicks: num(row.clicks),
        impressions: num(row.impressions),
        ctr: num(row.ctr),
        position: num(row.position)
    }));
}

function compactSearchConsole(sc) {
    if (!sc) return null;
    return {
        property: sc.property,
        periodStart: sc.periodStart,
        periodEnd: sc.periodEnd,
        source: sc.source,
        fetchedAt: sc.fetchedAt,
        clicks: num(sc.clicks),
        impressions: num(sc.impressions),
        ctr: num(sc.ctr),
        position: num(sc.position),
        topQueries: sampleRows(sc.topQueries).slice(0, TOP_ROWS),
        topPages: sampleRows(sc.topPages).slice(0, TOP_ROWS)
    };
}

async function triage(call, clientId, { all = false } = {}) {
    const id = idParam(clientId, "clientId");
    const [latest, findings, results, search] = await Promise.all([
        call("getLatestCheck", { clientId: id }),
        call("listFindings", { clientId: id }),
        call("getCheckResults", { clientId: id }),
        call("getSearchConsole", { clientId: id })
    ]);
    const allFindings = Array.isArray(findings.findings) ? findings.findings : [];
    const active = allFindings.filter(f => ACTIVE_FINDING_STATUSES.includes(f.status));
    const allResults = Array.isArray(results.results) ? results.results : [];
    const byOutcome = {};
    for (const r of allResults) byOutcome[r.outcome || ""] = (byOutcome[r.outcome || ""] || 0) + 1;
    const shown = all ? allResults : allResults.filter(r => !PASSING_OUTCOMES.includes(r.outcome));
    return {
        ok: true,
        clientId: Number(id),
        clientName: latest.clientName || findings.clientName || "",
        check: latest.check || null,
        counts: {
            findingsTotal: allFindings.length,
            findingsActive: active.length,
            resultsTotal: allResults.length,
            resultsShown: shown.length,
            byOutcome
        },
        findings: active,
        assignees: findings.assignees || [],
        results: shown,
        resultsFilter: all ? "all" : "excludes " + PASSING_OUTCOMES.join(", "),
        searchConsole: compactSearchConsole(search.searchConsole)
    };
}

function strikingRows(rows, { minImpressions, minPos, maxPos }) {
    return rows
        .filter(r => r.impressions >= minImpressions && r.position >= minPos && r.position <= maxPos)
        .map(r => Object.assign({}, r, {
            upsideClicks: Math.max(0, Math.round(r.impressions * TARGET_CTR - r.clicks))
        }))
        .sort((a, b) => b.upsideClicks - a.upsideClicks || b.impressions - a.impressions || a.position - b.position);
}

// Groups paired query/page rows by the exact ranking page URL: pages by total upside, queries
// within a page by upside (strikingRows order).
function groupByPage(rows) {
    const byPage = new Map();
    for (const r of rows) {
        if (!byPage.has(r.page)) byPage.set(r.page, { page: r.page, upsideClicks: 0, impressions: 0, clicks: 0, queries: [] });
        const g = byPage.get(r.page);
        g.upsideClicks += r.upsideClicks;
        g.impressions += r.impressions;
        g.clicks += r.clicks;
        g.queries.push({ query: r.query, clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position, upsideClicks: r.upsideClicks });
    }
    return [...byPage.values()]
        .sort((a, b) => b.upsideClicks - a.upsideClicks || b.impressions - a.impressions || (a.page < b.page ? -1 : a.page > b.page ? 1 : 0));
}

// With AuditHelm's paired query/page sample (top 100 rows), queries are grouped under the page
// that ranks for them (groupedByPage: true). Older snapshots and CSV imports have no pairs, so the
// result falls back to the two separate top-25 query and page lists (groupedByPage: false).
async function strikingDistance(call, clientId, opts = {}) {
    const id = idParam(clientId, "clientId");
    const bounds = {
        minImpressions: opts.minImpressions == null ? 100 : Number(opts.minImpressions),
        minPos: opts.minPos == null ? 8 : Number(opts.minPos),
        maxPos: opts.maxPos == null ? 20 : Number(opts.maxPos)
    };
    for (const [k, v] of Object.entries(bounds)) {
        if (!Number.isFinite(v) || v < 0) throw new AuditHelmError("invalid_input", k + " must be a non-negative number.");
    }
    if (bounds.minPos > bounds.maxPos) throw new AuditHelmError("invalid_input", "minPos must not be greater than maxPos.");
    const search = await call("getSearchConsole", { clientId: id });
    const sc = search.searchConsole;
    if (!sc) {
        return { ok: true, clientId: Number(id), bounds, groupedByPage: false, searchConsole: null, queries: [], pages: [], note: "No Search Console data is stored for this client." };
    }
    const period = { start: sc.periodStart, end: sc.periodEnd, property: sc.property };
    const pairs = queryPageRows(sc.queryPages);
    if (pairs.length > 0) {
        const matched = strikingRows(pairs, bounds);
        const pages = groupByPage(matched);
        return {
            ok: true,
            clientId: Number(id),
            bounds,
            groupedByPage: true,
            period,
            totals: {
                queries: matched.length,
                pages: pages.length,
                upsideClicks: matched.reduce((s, q) => s + q.upsideClicks, 0)
            },
            pages,
            note: "Upside = impressions x " + TARGET_CTR + " (about position-3 CTR) - clicks. Queries are grouped by the " +
                "exact page URL that ranks for them, from AuditHelm's top-" + pairs.length + " query-page rows (not the full property)."
        };
    }
    const queries = strikingRows(sampleRows(sc.topQueries), bounds);
    const pages = strikingRows(sampleRows(sc.topPages), bounds);
    return {
        ok: true,
        clientId: Number(id),
        bounds,
        groupedByPage: false,
        period,
        totals: {
            queries: queries.length,
            pages: pages.length,
            upsideClicks: queries.reduce((s, q) => s + q.upsideClicks, 0)
        },
        pages,
        queries,
        note: "Upside = impressions x " + TARGET_CTR + " (about position-3 CTR) - clicks. AuditHelm stores separate top-" +
            "25 query and page samples without query-page pairs, so queries are not mapped to pages."
    };
}

async function updateFinding(call, args = {}) {
    const params = { findingId: idParam(args.findingId, "findingId") };
    if (args.status != null) {
        if (!FINDING_STATUSES.includes(args.status)) {
            throw new AuditHelmError("invalid_input", "status must be one of: " + FINDING_STATUSES.join(", ") + ".");
        }
        params.status = args.status;
    }
    if (args.status === "Dismissed" && !(typeof args.dismissReason === "string" && args.dismissReason.trim())) {
        throw new AuditHelmError("invalid_input", "dismissReason is required when status is Dismissed.");
    }
    for (const key of ["assignee", "note", "dismissReason"]) {
        if (args[key] != null) params[key] = String(args[key]);
    }
    if (Object.keys(params).length === 1) {
        throw new AuditHelmError("invalid_input", "Give at least one of status, assignee, note, dismissReason.");
    }
    return call("updateFinding", params);
}

async function recheck(call, clientId) {
    const id = idParam(clientId, "clientId");
    try {
        return await call("startCheck", { clientId: id });
    } catch (e) {
        if (e && e.code === "check_already_running") {
            return { ok: true, clientId: Number(id), state: "already_running", started: false, message: ERROR_HINTS.check_already_running + " No new check was queued." };
        }
        throw e;
    }
}

module.exports = {
    DEFAULT_ENDPOINT, ACTIVE_FINDING_STATUSES, FINDING_STATUSES, TARGET_CTR,
    AuditHelmError, audithelmConfig, isConfigured, resolveClientId, createClient, errorResult, strikingRows, sampleRows
};
