"use strict";
// AuditHelm bridge (src/core/audithelm.js) and its MCP tools (src/mcp/audithelmTools.js).
// The bridge is one POST per call to the CloudPiston web service. Every test below comes from
// a stated requirement: the wire format, the fixed error vocabulary, the triage and
// striking-distance shaping, and that a tool turns an AuditHelm error into a toolError result
// instead of a throw. No network: a fake fetchImpl is routed by the action in the JSON body.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const { createClient, audithelmConfig, AuditHelmError } = require("../src/core/audithelm");
const { audithelmTools } = require("../src/mcp/audithelmTools");
const { run: cliRun } = require("../src/cli/audithelmCommand");
const credentials = require("../src/core/audithelmCredentials");
const { tmpWorkspace } = require("./helpers");

const USER = "user";
const PASS = "pass";
const API_KEY = "ahk_test";
const ENV = { AUDITHELM_CP_USER: USER, AUDITHELM_CP_PASS: PASS, AUDITHELM_API_KEY: API_KEY };
const DEFAULT_ENDPOINT = "https://secure.cloudpiston.com/cpservice/PAL-SE-1A2241C6B27-7F29B6DB";
// An empty keychain, so the env-only tests never read the real OS keychain.
const NO_KEYCHAIN = { getPassword: () => null };
const ENV_ONLY = { keychain: NO_KEYCHAIN, resolvePassword: () => ({ password: null, source: null }) };

// Fake fetch: route by the action in the JSON body. A route is {body} for a JSON response or
// {status, text} for a raw one. Every call is recorded for inspection.
function fakeFetch(routes = {}) {
    const calls = [];
    const fetchImpl = async (url, init) => {
        const body = JSON.parse(init.body);
        calls.push({ url, init, body });
        const route = routes[body.action] || {};
        const status = route.status || 200;
        if (route.text !== undefined) return { status, text: async () => route.text };
        return { status, text: async () => JSON.stringify(route.body || { ok: true }) };
    };
    fetchImpl.calls = calls;
    return fetchImpl;
}

function clientFor(routes) {
    const fetchImpl = fakeFetch(routes);
    return { fetchImpl, client: createClient({ config: audithelmConfig(ENV), fetchImpl }) };
}

async function cli(argv, options) {
    const out = [];
    const err = [];
    const write = { out: process.stdout.write, err: process.stderr.write };
    process.stdout.write = chunk => { out.push(String(chunk)); return true; };
    process.stderr.write = chunk => { err.push(String(chunk)); return true; };
    let code;
    try { code = await cliRun(argv, options); } finally {
        process.stdout.write = write.out;
        process.stderr.write = write.err;
    }
    return { code, stdout: out.join(""), stderr: err.join("") };
}

async function expectCode(promise, code) {
    await assert.rejects(promise, err => {
        assert.ok(err instanceof AuditHelmError, "expected an AuditHelmError, got " + err);
        assert.equal(err.code, code);
        assert.ok(typeof err.message === "string" && err.message.length > 0, "the error message is empty");
        return true;
    });
}

// ---------------------------------------------------------------- transport

test("call: POSTs action, apiKey and params as JSON with Basic auth to the default endpoint", async () => {
    const { fetchImpl, client } = clientFor({ listClients: { body: { ok: true, clients: [] } } });
    const res = await client.call("listClients", { page: 2 });

    assert.equal(fetchImpl.calls.length, 1);
    const sent = fetchImpl.calls[0];
    assert.equal(sent.url, DEFAULT_ENDPOINT);
    assert.equal(sent.init.method, "POST");
    assert.equal(sent.init.headers.Authorization, "Basic " + Buffer.from(USER + ":" + PASS).toString("base64"));
    assert.deepEqual(sent.body, { action: "listClients", apiKey: API_KEY, page: 2 });
    assert.deepEqual(res, { ok: true, clients: [] });
});

test("call: AUDITHELM_ENDPOINT overrides the default endpoint", async () => {
    const fetchImpl = fakeFetch({ listClients: { body: { ok: true } } });
    const config = audithelmConfig(Object.assign({}, ENV, { AUDITHELM_ENDPOINT: "https://audithelm.example.test/api" }));
    const client = createClient({ config, fetchImpl });

    await client.clients();
    assert.equal(fetchImpl.calls[0].url, "https://audithelm.example.test/api");
});

test("call: a missing credential throws not_configured before any fetch and never echoes a secret", async () => {
    const fetchImpl = fakeFetch({ listClients: { body: { ok: true } } });
    const envs = [
        { AUDITHELM_CP_PASS: PASS, AUDITHELM_API_KEY: API_KEY },
        { AUDITHELM_CP_USER: USER, AUDITHELM_API_KEY: API_KEY },
        { AUDITHELM_CP_USER: USER, AUDITHELM_CP_PASS: PASS }
    ];
    for (const env of envs) {
        const client = createClient({ config: audithelmConfig(env, ENV_ONLY), fetchImpl });
        await assert.rejects(client.clients(), err => {
            assert.equal(err.code, "not_configured");
            assert.ok(!err.message.includes(API_KEY), "the API key leaked into the message");
            assert.ok(!err.message.includes(PASS), "the password leaked into the message");
            return true;
        });
    }
    assert.equal(fetchImpl.calls.length, 0);
});

// ---------------------------------------------------------------- errors

test("call: the AuditHelm error vocabulary maps to AuditHelmError codes", async () => {
    for (const code of ["invalid_api_key", "unknown_action", "not_found"]) {
        const { client } = clientFor({ listClients: { body: { ok: false, error: code } } });
        await expectCode(client.clients(), code);
    }
    const { client } = clientFor({ startCheck: { body: { ok: false, error: "check_already_running" } } });
    await expectCode(client.call("startCheck", { clientId: "1" }), "check_already_running");
});

test("call: HTTP 401 is auth_failed and a non-JSON body is bad_response", async () => {
    const unauthorized = clientFor({ listClients: { status: 401, text: "Unauthorized" } }).client;
    await expectCode(unauthorized.clients(), "auth_failed");

    const garbage = clientFor({ listClients: { status: 200, text: "<html>not json</html>" } }).client;
    await expectCode(garbage.clients(), "bad_response");
});

// ---------------------------------------------------------------- triage

const FINDINGS = [
    { id: 1, rule: "titleMissing", status: "Open" },
    { id: 2, rule: "descriptionMissing", status: "In progress" },
    { id: 3, rule: "h1Missing", status: "Awaiting client" },
    { id: 4, rule: "canonicalRelative", status: "Awaiting platform" },
    { id: 5, rule: "brokenLink", status: "Resolved" },
    { id: 6, rule: "imgAlt", status: "Dismissed" }
];
const RESULTS = [
    { rule: "titlePresent", outcome: "healthy" },
    { rule: "descriptionPresent", outcome: "not_applicable" },
    { rule: "h1Present", outcome: "needs_attention" },
    { rule: "links", outcome: "not_evaluated" }
];

function searchConsole() {
    return {
        property: "sc-domain:acme.test",
        periodStart: "2026-10-01",
        periodEnd: "2026-10-31",
        clicks: "120",
        impressions: "4000",
        ctr: "0.03",
        position: "14.2",
        topQueries: { rows: [{ label: "seo audit", clicks: "12", impressions: "900", ctr: "0.013", position: "11.5" }] },
        topPages: { rows: [{ label: "/pricing", clicks: "30", impressions: "1200", ctr: "0.025", position: "9.1" }] }
    };
}

function triageRoutes(sc = searchConsole()) {
    return {
        getLatestCheck: { body: { ok: true, clientName: "Acme", check: { id: 9, status: "complete" } } },
        listFindings: { body: { ok: true, assignees: ["ana"], findings: FINDINGS } },
        getCheckResults: { body: { ok: true, results: RESULTS } },
        getSearchConsole: { body: { ok: true, searchConsole: sc } }
    };
}

test("triage: reads the four sources for one client and keeps only active findings and failing results", async () => {
    const { fetchImpl, client } = clientFor(triageRoutes());
    const t = await client.triage(7);

    const actions = fetchImpl.calls.map(c => c.body.action).sort();
    assert.deepEqual(actions, ["getCheckResults", "getLatestCheck", "getSearchConsole", "listFindings"]);
    for (const sent of fetchImpl.calls) assert.equal(sent.body.clientId, "7");

    assert.equal(t.ok, true);
    assert.equal(t.clientId, 7);
    assert.deepEqual(t.findings.map(f => f.id).sort((a, b) => a - b), [1, 2, 3, 4]);
    assert.equal(t.counts.findingsTotal, 6);
    assert.equal(t.counts.findingsActive, 4);
    assert.equal(t.counts.resultsTotal, 4);
    assert.equal(t.counts.resultsShown, 2);
    assert.deepEqual(t.counts.byOutcome, {
        needs_attention: 1,
        healthy: 1,
        not_applicable: 1,
        not_evaluated: 1
    });
    assert.deepEqual(t.results.map(r => r.outcome).sort(), ["needs_attention", "not_evaluated"]);
});

test("triage: all:true keeps the passing outcomes", async () => {
    const t = await clientFor(triageRoutes()).client.triage(7, { all: true });
    assert.equal(t.counts.resultsShown, 4);
    assert.deepEqual(t.results.map(r => r.outcome).sort(), ["healthy", "needs_attention", "not_applicable", "not_evaluated"]);
    assert.deepEqual(t.findings.map(f => f.id).sort((a, b) => a - b), [1, 2, 3, 4]);
});

test("triage: Search Console rows come back with numeric values and null stays null", async () => {
    const t = await clientFor(triageRoutes()).client.triage(7);
    const sc = t.searchConsole;
    assert.equal(sc.property, "sc-domain:acme.test");
    assert.strictEqual(sc.clicks, 120);
    assert.strictEqual(sc.impressions, 4000);
    assert.strictEqual(sc.ctr, 0.03);
    assert.strictEqual(sc.position, 14.2);

    const query = sc.topQueries[0];
    assert.equal(query.label, "seo audit");
    assert.strictEqual(query.clicks, 12);
    assert.strictEqual(query.impressions, 900);
    assert.strictEqual(query.ctr, 0.013);
    assert.strictEqual(query.position, 11.5);

    const page = sc.topPages[0];
    assert.equal(page.label, "/pricing");
    assert.strictEqual(page.clicks, 30);
    assert.strictEqual(page.impressions, 1200);
    assert.strictEqual(page.position, 9.1);

    const none = await clientFor(triageRoutes(null)).client.triage(7);
    assert.strictEqual(none.searchConsole, null);
});

// ---------------------------------------------------------------- striking distance

const SD_ROWS = {
    property: "sc-domain:acme.test",
    periodStart: "2026-10-01",
    periodEnd: "2026-10-31",
    topQueries: { rows: [
        { label: "q-pos-8", clicks: "10", impressions: "1000", ctr: "0.01", position: "8" },
        { label: "q-pos-20", clicks: "40", impressions: "500", ctr: "0.08", position: "20" },
        { label: "q-pos-7", clicks: "100", impressions: "5000", ctr: "0.02", position: "7" },
        { label: "q-pos-21", clicks: "10", impressions: "2000", ctr: "0.005", position: "21" },
        { label: "q-low-impressions", clicks: "0", impressions: "99", ctr: "0", position: "12" },
        { label: "q-min-impressions", clicks: "0", impressions: "100", ctr: "0", position: "12" },
        { label: "q-zero-upside", clicks: "25", impressions: "200", ctr: "0.125", position: "12" }
    ] },
    topPages: { rows: [
        { label: "/pricing", clicks: "0", impressions: "300", ctr: "0", position: "10" },
        { label: "/features", clicks: "5", impressions: "400", ctr: "0.0125", position: "15" }
    ] }
};

function sdRoutes() {
    return { getSearchConsole: { body: { ok: true, searchConsole: SD_ROWS } } };
}

test("strikingDistance: default bounds are 8-20 and 100 impressions, ranked by click upside", async () => {
    const d = await clientFor(sdRoutes()).client.strikingDistance(7);
    assert.equal(d.ok, true);
    assert.deepEqual(d.bounds, { minImpressions: 100, minPos: 8, maxPos: 20 });

    assert.deepEqual(d.queries.map(q => q.label).sort(), ["q-min-impressions", "q-pos-20", "q-pos-8", "q-zero-upside"]);
    const byLabel = Object.fromEntries(d.queries.map(q => [q.label, q]));
    assert.strictEqual(byLabel["q-pos-8"].upsideClicks, 90);
    assert.strictEqual(byLabel["q-pos-20"].upsideClicks, 10);
    assert.strictEqual(byLabel["q-min-impressions"].upsideClicks, 10);
    assert.strictEqual(byLabel["q-zero-upside"].upsideClicks, 0);
    const upside = d.queries.map(q => q.upsideClicks);
    for (let i = 1; i < upside.length; i++) {
        assert.ok(upside[i - 1] >= upside[i], "queries are not sorted by upsideClicks descending");
    }

    assert.deepEqual(d.pages.map(p => p.label), ["/features", "/pricing"]);
    assert.strictEqual(d.pages[0].upsideClicks, 35);
    assert.strictEqual(d.pages[1].upsideClicks, 30);
    assert.equal(d.totals.queries, 4);
    assert.equal(d.totals.pages, 2);
});

test("strikingDistance: custom bounds select a different window", async () => {
    const d = await clientFor(sdRoutes()).client.strikingDistance(7, { minImpressions: 1000, minPos: 1, maxPos: 8 });
    assert.deepEqual(d.bounds, { minImpressions: 1000, minPos: 1, maxPos: 8 });
    assert.deepEqual(d.queries.map(q => q.label), ["q-pos-7", "q-pos-8"]);
    assert.strictEqual(d.queries[0].upsideClicks, 400);
    assert.strictEqual(d.queries[1].upsideClicks, 90);
    assert.deepEqual(d.pages, []);
});

test("strikingDistance: minPos above maxPos is invalid_input and sends nothing", async () => {
    const { fetchImpl, client } = clientFor(sdRoutes());
    await expectCode(client.strikingDistance(7, { minPos: 20, maxPos: 8 }), "invalid_input");
    assert.equal(fetchImpl.calls.length, 0);
});

test("strikingDistance: no Search Console data gives empty lists and ok", async () => {
    const d = await clientFor({ getSearchConsole: { body: { ok: true, searchConsole: null } } })
        .client.strikingDistance(7);
    assert.equal(d.ok, true);
    assert.deepEqual(d.queries, []);
    assert.deepEqual(d.pages, []);
});

const QP_ROWS = Object.assign({}, SD_ROWS, {
    queryPages: [
        // /a: upside 90 + 10 = 100
        { query: "a-big", page: "https://acme.test/a", clicks: "10", impressions: "1000", ctr: "0.01", position: "8" },
        { query: "a-small", page: "https://acme.test/a", clicks: "40", impressions: "500", ctr: "0.08", position: "20" },
        // /b: upside 150
        { query: "b-only", page: "https://acme.test/b", clicks: "50", impressions: "2000", ctr: "0.025", position: "11.4" },
        // the same query ranking on a second URL stays under that URL
        { query: "a-big", page: "https://acme.test/c", clicks: "0", impressions: "100", ctr: "0", position: "15" },
        // excluded: position 7.9, position 20.1, impressions 99
        { query: "too-high", page: "https://acme.test/a", clicks: "0", impressions: "9000", ctr: "0", position: "7.9" },
        { query: "too-low", page: "https://acme.test/b", clicks: "0", impressions: "9000", ctr: "0", position: "20.1" },
        { query: "too-few", page: "https://acme.test/d", clicks: "0", impressions: "99", ctr: "0", position: "12" }
    ]
});

test("strikingDistance: queryPages groups queries by exact page URL, pages and queries by upside", async () => {
    const d = await clientFor({ getSearchConsole: { body: { ok: true, searchConsole: QP_ROWS } } })
        .client.strikingDistance(7);
    assert.equal(d.ok, true);
    assert.strictEqual(d.groupedByPage, true);
    assert.strictEqual(d.queries, undefined);
    assert.deepEqual(d.pages.map(p => p.page), ["https://acme.test/b", "https://acme.test/a", "https://acme.test/c"]);
    assert.deepEqual(d.pages.map(p => p.upsideClicks), [150, 100, 10]);
    assert.deepEqual(d.pages[1].queries.map(q => [q.query, q.upsideClicks]), [["a-big", 90], ["a-small", 10]]);
    assert.strictEqual(d.pages[0].queries[0].position, 11.4);
    assert.strictEqual(d.pages[0].impressions, 2000);
    assert.deepEqual(d.totals, { queries: 4, pages: 3, upsideClicks: 260 });
    assert.deepEqual(d.period, { start: "2026-10-01", end: "2026-10-31", property: "sc-domain:acme.test" });
});

test("strikingDistance: empty or missing queryPages falls back to the two ungrouped lists", async () => {
    for (const sc of [Object.assign({}, SD_ROWS, { queryPages: [] }), SD_ROWS]) {
        const d = await clientFor({ getSearchConsole: { body: { ok: true, searchConsole: sc } } })
            .client.strikingDistance(7);
        assert.strictEqual(d.groupedByPage, false);
        assert.deepEqual(d.pages.map(p => p.label), ["/features", "/pricing"]);
        assert.equal(d.queries.length, 4);
    }
    const none = await clientFor({ getSearchConsole: { body: { ok: true, searchConsole: null } } })
        .client.strikingDistance(7);
    assert.strictEqual(none.groupedByPage, false);
});

// ---------------------------------------------------------------- updateFinding

test("updateFinding: dismissing needs a reason, and the reason reaches the request body", async () => {
    const missing = clientFor({ updateFinding: { body: { ok: true } } });
    await expectCode(missing.client.updateFinding({ findingId: 3, status: "Dismissed" }), "invalid_input");
    assert.equal(missing.fetchImpl.calls.length, 0);

    const { fetchImpl, client } = clientFor({ updateFinding: { body: { ok: true, updated: true } } });
    const res = await client.updateFinding({ findingId: 3, status: "Dismissed", dismissReason: "duplicate of finding 2" });
    assert.deepEqual(res, { ok: true, updated: true });
    assert.equal(fetchImpl.calls.length, 1);
    const body = fetchImpl.calls[0].body;
    assert.equal(body.action, "updateFinding");
    assert.equal(body.findingId, "3");
    assert.equal(body.status, "Dismissed");
    assert.equal(body.dismissReason, "duplicate of finding 2");
});

test("updateFinding: an unknown status and a non-integer id are rejected before any request", async () => {
    const { fetchImpl, client } = clientFor({ updateFinding: { body: { ok: true } } });
    await expectCode(client.updateFinding({ findingId: 3, status: "Bogus" }), "invalid_input");
    await expectCode(client.updateFinding({ findingId: 1.5, note: "hi" }), "invalid_input");
    await expectCode(client.updateFinding({ findingId: "abc", note: "hi" }), "invalid_input");
    assert.equal(fetchImpl.calls.length, 0);
});

// ---------------------------------------------------------------- recheck

test("recheck: check_already_running resolves to already_running instead of throwing", async () => {
    const { client } = clientFor({ startCheck: { body: { ok: false, error: "check_already_running" } } });
    const res = await client.recheck(4);
    assert.equal(res.ok, true);
    assert.equal(res.state, "already_running");
});

test("recheck: a normal startCheck response comes back unchanged", async () => {
    const started = { ok: true, clientId: 4, status: "queued" };
    const { client } = clientFor({ startCheck: { body: started } });
    assert.deepEqual(await client.recheck(4), started);
});

// ---------------------------------------------------------------- crawler reads

test("crawlPages and dataForSeo send the getCrawlPages and getDataForSeo actions", async () => {
    const { fetchImpl, client } = clientFor({
        getCrawlPages: { body: { ok: true, pages: [{ url: "https://acme.test/", status: 200 }] } },
        getDataForSeo: { body: { ok: true, backlinks: 12 } }
    });
    const pages = await client.crawlPages(5);
    const seo = await client.dataForSeo(6);

    assert.equal(pages.pages[0].url, "https://acme.test/");
    assert.equal(seo.backlinks, 12);
    assert.deepEqual(fetchImpl.calls.map(c => c.body.action), ["getCrawlPages", "getDataForSeo"]);
    assert.equal(fetchImpl.calls[0].body.clientId, "5");
    assert.equal(fetchImpl.calls[1].body.clientId, "6");
});

// ---------------------------------------------------------------- keyword metrics

const METRICS = {
    ok: true,
    rows: [
        {
            keyword: "garage shelving", searchVolume: 720, monthlySearches: 710, cpc: 1.25, competition: "LOW",
            keywordDifficulty: 12, difficultyError: null, location: "Utah,United States", locationCode: "21133",
            difficultyLocation: "United States", fetchedAt: "2026-12-04T10:00:00Z", fromCache: false
        },
        {
            keyword: "polished concrete, utah", searchVolume: null, monthlySearches: null, cpc: null, competition: null,
            keywordDifficulty: null, difficultyError: "Labs timeout", location: "Utah,United States", locationCode: "21133",
            difficultyLocation: "United States", fetchedAt: "2026-12-04T10:00:00Z", fromCache: true
        }
    ],
    cost: 0.102,
    location: "Utah,United States",
    locationCode: "21133",
    difficultyLocation: "United States",
    language: "en"
};

test("keywordMetrics: sends getKeywordMetrics with keywords as an array and passes rows through", async () => {
    const { fetchImpl, client } = clientFor({ getKeywordMetrics: { body: METRICS } });
    const res = await client.keywordMetrics(7, {
        keywords: ["garage shelving", "polished concrete, utah"],
        location: "Utah",
        language: "es",
        refresh: true
    });

    assert.equal(fetchImpl.calls.length, 1);
    const sent = fetchImpl.calls[0].body;
    assert.equal(sent.action, "getKeywordMetrics");
    assert.equal(sent.clientId, "7");
    assert.deepEqual(sent.keywords, ["garage shelving", "polished concrete, utah"]);
    assert.equal(sent.location, "Utah");
    assert.equal(sent.language, "es");
    assert.equal(sent.refresh, true);
    assert.deepEqual(res, METRICS);
    assert.strictEqual(res.rows[1].searchVolume, null);
});

test("keywordMetrics: optional location, language and refresh are omitted, so the pal defaults apply", async () => {
    const { fetchImpl, client } = clientFor({ getKeywordMetrics: { body: { ok: true, rows: [] } } });
    await client.keywordMetrics(7, { keywords: ["seo audit"] });

    const sent = fetchImpl.calls[0].body;
    assert.equal("location" in sent, false);
    assert.equal("language" in sent, false);
    assert.equal("refresh" in sent, false);
});

test("keywordMetrics: more than 1000 keywords is keyword_cap and sends nothing", async () => {
    const { fetchImpl, client } = clientFor({});
    const keywords = Array.from({ length: 1001 }, (_, i) => "kw " + i);
    await expectCode(client.keywordMetrics(7, { keywords }), "keyword_cap");
    assert.equal(fetchImpl.calls.length, 0);
});

test("keywordMetrics: an older AuditHelm without the action says to update it", async () => {
    const { client } = clientFor({ getKeywordMetrics: { body: { ok: false, error: "unknown_action" } } });
    await assert.rejects(client.keywordMetrics(7, { keywords: ["seo audit"] }), err => {
        assert.equal(err.code, "unknown_action");
        assert.match(err.message, /deployed AuditHelm pal is older/);
        return true;
    });
});

test("CLI keyword-metrics: one positional per keyword keeps commas, linked client, flags reach the action", async () => {
    const ws = tmpWorkspace();
    credentials.writeLink(ws, { clientId: 7, host: "acme.test" });
    const options = fetchImpl => ({ env: ENV, fetchImpl, keychain: NO_KEYCHAIN, resolvePassword: () => ({ password: null, source: null }) });
    try {
        const fetchImpl = fakeFetch({ getKeywordMetrics: { body: METRICS } });
        const r = await cli(["keyword-metrics", "garage shelving", "polished concrete, utah",
            "--location", "Utah", "--language", "es", "--refresh", "--json", "--dir", ws], options(fetchImpl));
        assert.equal(r.code, 0, r.stderr);
        const sent = fetchImpl.calls[0].body;
        assert.equal(sent.clientId, "7");
        assert.deepEqual(sent.keywords, ["garage shelving", "polished concrete, utah"]);
        assert.equal(sent.location, "Utah");
        assert.equal(sent.language, "es");
        assert.equal(sent.refresh, true);
        assert.deepEqual(JSON.parse(r.stdout), METRICS);

        const explicit = fakeFetch({ getKeywordMetrics: { body: METRICS } });
        const r2 = await cli(["keyword-metrics", "9", "kw", "--json", "--dir", ws], options(explicit));
        assert.equal(r2.code, 0, r2.stderr);
        assert.equal(explicit.calls[0].body.clientId, "9");
        assert.deepEqual(explicit.calls[0].body.keywords, ["kw"]);

        const human = await cli(["keyword-metrics", "garage shelving", "--dir", ws], options(fakeFetch({ getKeywordMetrics: { body: METRICS } })));
        assert.equal(human.code, 0, human.stderr);
        assert.match(human.stdout, /garage shelving {2}volume 720/);
        assert.match(human.stdout, /volume null/);
        assert.match(human.stdout, /cost 0.102/);
    } finally {
        fs.rmSync(ws, { recursive: true, force: true });
    }
});

// ---------------------------------------------------------------- keyword ideas

const IDEAS = {
    ok: true,
    rows: [
        {
            keyword: "garage shelving systems", searchVolume: 320, monthlySearches: 310, cpc: 1.1, competition: "LOW",
            keywordDifficulty: null, location: "Utah,United States", locationCode: "21133",
            fetchedAt: "2026-12-04T10:00:00Z", fromCache: false, source: "google_ads",
            seedKeyword: "garage shelving", domain: null, rankPosition: null, rankUrl: null
        },
        {
            keyword: "wall mounted garage shelving", searchVolume: null, monthlySearches: null, cpc: null, competition: null,
            keywordDifficulty: null, location: "Utah,United States", locationCode: "21133",
            fetchedAt: "2026-12-04T10:00:00Z", fromCache: true, source: "google_ads",
            seedKeyword: "garage shelving", domain: null, rankPosition: null, rankUrl: null
        }
    ],
    cost: 0.09,
    mode: "seeds",
    location: "Utah,United States",
    locationCode: "21133",
    language: "en",
    truncated: false
};

test("keywordIdeas: sends getKeywordIdeas with mode and seeds as an array and passes the response through", async () => {
    const { fetchImpl, client } = clientFor({ getKeywordIdeas: { body: IDEAS } });
    const res = await client.keywordIdeas(7, {
        mode: "seeds",
        seeds: ["garage shelving", "polished concrete, utah"],
        location: "Utah",
        language: "es",
        limit: 50,
        minVolume: 10,
        refresh: true
    });

    assert.equal(fetchImpl.calls.length, 1);
    const sent = fetchImpl.calls[0].body;
    assert.equal(sent.action, "getKeywordIdeas");
    assert.equal(sent.clientId, "7");
    assert.equal(sent.mode, "seeds");
    assert.deepEqual(sent.seeds, ["garage shelving", "polished concrete, utah"]);
    assert.equal(sent.location, "Utah");
    assert.equal(sent.language, "es");
    assert.equal(sent.limit, 50);
    assert.equal(sent.minVolume, 10);
    assert.equal(sent.refresh, true);
    assert.deepEqual(res, IDEAS);
    assert.strictEqual(res.rows[1].searchVolume, null);
});

test("keywordIdeas: optional params are omitted, so the pal defaults apply", async () => {
    const { fetchImpl, client } = clientFor({ getKeywordIdeas: { body: { ok: true, rows: [] } } });
    await client.keywordIdeas(7, { mode: "site" });

    const sent = fetchImpl.calls[0].body;
    for (const key of ["domain", "competitorDomain", "location", "language", "limit", "minVolume", "refresh", "seeds"]) {
        assert.equal(key in sent, false, key + " was sent");
    }
});

test("keywordIdeas: site and competitor_ranked send domain; gap sends competitorDomain", async () => {
    const { fetchImpl, client } = clientFor({ getKeywordIdeas: { body: { ok: true, rows: [] } } });
    await client.keywordIdeas(7, { mode: "site", domain: "acme.test" });
    await client.keywordIdeas(7, { mode: "competitor_ranked", domain: "acme.test" });
    await client.keywordIdeas(7, { mode: "gap", competitorDomain: "rival.test" });

    assert.equal(fetchImpl.calls[0].body.domain, "acme.test");
    assert.equal(fetchImpl.calls[1].body.domain, "acme.test");
    assert.equal(fetchImpl.calls[2].body.competitorDomain, "rival.test");
    assert.equal("domain" in fetchImpl.calls[2].body, false);
});

test("keywordIdeas: an invalid mode is bad_mode and sends nothing", async () => {
    const { fetchImpl, client } = clientFor({});
    await expectCode(client.keywordIdeas(7, {}), "bad_mode");
    await expectCode(client.keywordIdeas(7, { mode: "bogus" }), "bad_mode");
    assert.equal(fetchImpl.calls.length, 0);
});

test("keywordIdeas: more than 20 seeds is seed_cap and no seeds is invalid_input, sending nothing", async () => {
    const { fetchImpl, client } = clientFor({});
    const seeds = Array.from({ length: 21 }, (_, i) => "seed " + i);
    await expectCode(client.keywordIdeas(7, { mode: "seeds", seeds }), "seed_cap");
    await expectCode(client.keywordIdeas(7, { mode: "seeds", seeds: [] }), "invalid_input");
    assert.equal(fetchImpl.calls.length, 0);
});

test("keywordIdeas: competitor_ranked needs domain and gap needs competitorDomain, bad_domain with no request", async () => {
    const { fetchImpl, client } = clientFor({});
    await expectCode(client.keywordIdeas(7, { mode: "competitor_ranked" }), "bad_domain");
    await expectCode(client.keywordIdeas(7, { mode: "gap" }), "bad_domain");
    assert.equal(fetchImpl.calls.length, 0);
});

test("keywordIdeas: an older AuditHelm without the action says to update it", async () => {
    const { client } = clientFor({ getKeywordIdeas: { body: { ok: false, error: "unknown_action" } } });
    await assert.rejects(client.keywordIdeas(7, { mode: "seeds", seeds: ["seo audit"] }), err => {
        assert.equal(err.code, "unknown_action");
        assert.match(err.message, /deployed AuditHelm pal is older/);
        return true;
    });
});

test("keywordIdeas: unknown_action names both causes, the action, mode, and key inputs, and keeps code and status", async () => {
    const { client } = clientFor({ getKeywordIdeas: { status: 200, body: { ok: false, error: "unknown_action" } } });
    await assert.rejects(client.keywordIdeas(7, { mode: "gap", competitorDomain: "rival.test", limit: 50 }), err => {
        assert.equal(err.code, "unknown_action");
        assert.match(err.message, /getKeywordIdeas/);
        assert.match(err.message, /mode=gap/);
        assert.match(err.message, /competitorDomain=rival\.test/);
        assert.match(err.message, /limit=50/);
        assert.match(err.message, /older/);
        assert.match(err.message, /rejected an input value or failed internally/);
        return true;
    });
    await assert.rejects(client.keywordIdeas(7, { mode: "seeds", seeds: ["a", "b", "c"] }), err => {
        assert.match(err.message, /seeds=3/);
        assert.doesNotMatch(err.message, /a, b/);
        return true;
    });
});

test("CLI keyword-ideas: one positional per seed keeps commas, linked client, flags reach the action", async () => {
    const ws = tmpWorkspace();
    credentials.writeLink(ws, { clientId: 7, host: "acme.test" });
    const options = fetchImpl => ({ env: ENV, fetchImpl, keychain: NO_KEYCHAIN, resolvePassword: () => ({ password: null, source: null }) });
    try {
        const fetchImpl = fakeFetch({ getKeywordIdeas: { body: IDEAS } });
        const r = await cli(["keyword-ideas", "garage shelving", "polished concrete, utah", "--mode", "seeds",
            "--location", "Utah", "--language", "es", "--limit", "50", "--min-volume", "10", "--refresh", "--json", "--dir", ws], options(fetchImpl));
        assert.equal(r.code, 0, r.stderr);
        const sent = fetchImpl.calls[0].body;
        assert.equal(sent.clientId, "7");
        assert.equal(sent.mode, "seeds");
        assert.deepEqual(sent.seeds, ["garage shelving", "polished concrete, utah"]);
        assert.equal(sent.location, "Utah");
        assert.equal(sent.language, "es");
        assert.equal(sent.limit, 50);
        assert.equal(sent.minVolume, 10);
        assert.equal(sent.refresh, true);
        assert.deepEqual(JSON.parse(r.stdout), IDEAS);

        const explicit = fakeFetch({ getKeywordIdeas: { body: IDEAS } });
        const r2 = await cli(["keyword-ideas", "9", "--mode", "site", "--domain", "acme.test", "--json", "--dir", ws], options(explicit));
        assert.equal(r2.code, 0, r2.stderr);
        assert.equal(explicit.calls[0].body.clientId, "9");
        assert.equal(explicit.calls[0].body.mode, "site");
        assert.equal(explicit.calls[0].body.domain, "acme.test");
        assert.equal("seeds" in explicit.calls[0].body, false);

        const ranked = Object.assign({}, IDEAS, {
            mode: "competitor_ranked",
            rows: [Object.assign({}, IDEAS.rows[0], { rankPosition: 4, rankUrl: "https://acme.test/shelving" })]
        });
        const human = await cli(["keyword-ideas", "--mode", "competitor_ranked", "--domain", "acme.test", "--dir", ws],
            options(fakeFetch({ getKeywordIdeas: { body: ranked } })));
        assert.equal(human.code, 0, human.stderr);
        assert.match(human.stdout, /garage shelving systems {2}volume 320/);
        assert.match(human.stdout, /rank 4 https:\/\/acme\.test\/shelving/);
        assert.match(human.stdout, /cost 0.09/);
    } finally {
        fs.rmSync(ws, { recursive: true, force: true });
    }
});

// ---------------------------------------------------------------- MCP tools

test("audithelmTools: none without the three env vars, twelve when all three are set", () => {
    assert.deepEqual(audithelmTools({}, ENV_ONLY), []);
    assert.deepEqual(audithelmTools({ AUDITHELM_CP_USER: USER, AUDITHELM_CP_PASS: PASS }, ENV_ONLY), []);

    const names = audithelmTools(ENV).map(t => t.name).sort();
    assert.deepEqual(names, [
        "audithelm_clients",
        "audithelm_crawl_pages",
        "audithelm_dataforseo",
        "audithelm_keyword_ideas",
        "audithelm_keyword_metrics",
        "audithelm_link_checks",
        "audithelm_page_facts",
        "audithelm_recheck",
        "audithelm_requirements",
        "audithelm_striking_distance",
        "audithelm_triage",
        "audithelm_update_finding"
    ]);
});

test("audithelmTools: keyword_ideas is listed directly after keyword_metrics", () => {
    const names = audithelmTools(ENV).map(t => t.name);
    assert.equal(names[names.indexOf("audithelm_keyword_metrics") + 1], "audithelm_keyword_ideas");
});

test("audithelmTools: run uses ctx.audithelmClient and returns a JSON message", async () => {
    const { fetchImpl, client } = clientFor({
        listClients: { body: { ok: true, clients: [{ id: 1, name: "Acme" }] } }
    });
    const tool = audithelmTools(ENV).find(t => t.name === "audithelm_clients");
    const out = await tool.run({ audithelmClient: client }, {});

    assert.equal(fetchImpl.calls.length, 1);
    assert.equal(out.ok, true);
    assert.deepEqual(JSON.parse(out.message).clients, [{ id: 1, name: "Acme" }]);
});

test("audithelmTools: an AuditHelm error returns toolError with the code, not a throw", async () => {
    const { client } = clientFor({ listClients: { body: { ok: false, error: "not_found" } } });
    const tool = audithelmTools(ENV).find(t => t.name === "audithelm_clients");
    const out = await tool.run({ audithelmClient: client }, {});

    assert.equal(out.toolError, true);
    assert.equal(out.ok, false);
    assert.equal(out.error, "not_found");
});

test("audithelmTools: a local validation failure is also a toolError, with no request", async () => {
    const { fetchImpl, client } = clientFor({});
    const tool = audithelmTools(ENV).find(t => t.name === "audithelm_update_finding");
    const out = await tool.run({ audithelmClient: client }, { findingId: 2, status: "Bogus" });

    assert.equal(out.toolError, true);
    assert.equal(out.error, "invalid_input");
    assert.equal(fetchImpl.calls.length, 0);
});

test("audithelmTools: keyword_metrics passes its args and a spend-cap error becomes toolError with the hint", async () => {
    const { fetchImpl, client } = clientFor({ getKeywordMetrics: { body: METRICS } });
    const tool = audithelmTools(ENV).find(t => t.name === "audithelm_keyword_metrics");
    const out = await tool.run({ audithelmClient: client }, { clientId: 7, keywords: ["garage shelving"], location: "Utah" });
    assert.equal(out.ok, true);
    assert.deepEqual(fetchImpl.calls[0].body.keywords, ["garage shelving"]);
    assert.equal(fetchImpl.calls[0].body.location, "Utah");

    const capped = clientFor({ getKeywordMetrics: { body: { ok: false, error: "spend_cap_client" } } });
    const fail = await tool.run({ audithelmClient: capped.client }, { clientId: 7, keywords: ["garage shelving"] });
    assert.equal(fail.toolError, true);
    assert.equal(fail.error, "spend_cap_client");
    assert.match(fail.message, /keywordMetricsMonthlyCapUsd/);
});

test("audithelmTools: the keyword_metrics input shape caps keywords at 1-1000 of max 80 characters", () => {
    const tool = audithelmTools(ENV).find(t => t.name === "audithelm_keyword_metrics");
    const shape = tool.inputShape.keywords;
    assert.equal(shape.safeParse(Array.from({ length: 1000 }, (_, i) => "kw " + i)).success, true);
    assert.equal(shape.safeParse(Array.from({ length: 1001 }, (_, i) => "kw " + i)).success, false);
    assert.equal(shape.safeParse([]).success, false);
    assert.equal(shape.safeParse(["x".repeat(80)]).success, true);
    assert.equal(shape.safeParse(["x".repeat(81)]).success, false);
});

test("audithelmTools: keyword_ideas passes its args and a spend-cap error becomes toolError with the hint", async () => {
    const { fetchImpl, client } = clientFor({ getKeywordIdeas: { body: IDEAS } });
    const tool = audithelmTools(ENV).find(t => t.name === "audithelm_keyword_ideas");
    const out = await tool.run({ audithelmClient: client }, { clientId: 7, mode: "seeds", seeds: ["garage shelving"], limit: 50 });
    assert.equal(out.ok, true);
    assert.equal(fetchImpl.calls[0].body.mode, "seeds");
    assert.deepEqual(fetchImpl.calls[0].body.seeds, ["garage shelving"]);
    assert.equal(fetchImpl.calls[0].body.limit, 50);

    await tool.run({ audithelmClient: client }, { clientId: 7, mode: "site" });
    assert.equal(fetchImpl.calls[1].body.limit, 50, "MCP default limit is 50 when none is given");
    await tool.run({ audithelmClient: client }, { clientId: 7, mode: "site", limit: 300 });
    assert.equal(fetchImpl.calls[2].body.limit, 300);

    const capped = clientFor({ getKeywordIdeas: { body: { ok: false, error: "spend_cap_client" } } });
    const fail = await tool.run({ audithelmClient: capped.client }, { clientId: 7, mode: "seeds", seeds: ["garage shelving"] });
    assert.equal(fail.toolError, true);
    assert.equal(fail.error, "spend_cap_client");
    assert.match(fail.message, /keyword spend cap/);
});

test("audithelmTools: the keyword_ideas input shape enforces its modes and limits", () => {
    const tool = audithelmTools(ENV).find(t => t.name === "audithelm_keyword_ideas");
    const shape = tool.inputShape;
    assert.equal(shape.mode.safeParse("seeds").success, true);
    assert.equal(shape.mode.safeParse("bogus").success, false);
    assert.equal(shape.seeds.safeParse(Array.from({ length: 20 }, (_, i) => "seed " + i)).success, true);
    assert.equal(shape.seeds.safeParse(Array.from({ length: 21 }, (_, i) => "seed " + i)).success, false);
    assert.equal(shape.seeds.safeParse([]).success, false);
    assert.equal(shape.seeds.safeParse(["x".repeat(80)]).success, true);
    assert.equal(shape.seeds.safeParse(["x".repeat(81)]).success, false);
    assert.equal(shape.limit.safeParse(1000).success, true);
    assert.equal(shape.limit.safeParse(1001).success, false);
    assert.equal(shape.limit.safeParse(0).success, false);
    assert.equal(shape.minVolume.safeParse(0).success, true);
    assert.equal(shape.minVolume.safeParse(-1).success, false);
});

test("MCP server: audithelm_* tools are listed only when AuditHelm is configured", async () => {
    const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
    const { InMemoryTransport } = require("@modelcontextprotocol/sdk/inMemory.js");
    const { createServer } = require("../src/mcp/server");
    const { tmpWorkspace } = require("./helpers");
    const fs = require("fs");
    async function listed(env) {
        const ws = tmpWorkspace();
        const server = createServer(async () => { throw new Error("context must stay lazy"); }, ws, { env, audithelmOptions: ENV_ONLY });
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "audithelm-listing-test", version: "1" });
        await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
        const names = (await client.listTools()).tools.map(tool => tool.name);
        await client.close();
        fs.rmSync(ws, { recursive: true, force: true });
        return names.filter(name => name.startsWith("audithelm_"));
    }
    assert.deepStrictEqual(await listed({}), []);
    const configured = await listed({ AUDITHELM_CP_USER: "user", AUDITHELM_CP_PASS: "pass", AUDITHELM_API_KEY: "ahk_test" });
    assert.equal(configured.length, 12);
});

test("call: bad_request and server_error keep their own code and hint, not invalid_api_key", async () => {
    for (const code of ["bad_request", "server_error"]) {
        const { client } = clientFor({ listClients: { body: { ok: false, error: code, message: "request body is empty" } } });
        await assert.rejects(client.clients(), e => {
            assert.equal(e.code, code);
            assert.match(e.message, new RegExp("\\(" + code + "\\)"));
            assert.match(e.message, /Detail: request body is empty/);
            assert.doesNotMatch(e.message, /invalid_api_key/);
            return true;
        });
    }
});
