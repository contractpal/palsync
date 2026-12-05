"use strict";
// AuditHelm fix-data reads: getLinkChecks, getPageFacts, getRequirements, as client methods, MCP
// tools (audithelm_link_checks, audithelm_page_facts, audithelm_requirements) and CLI subcommands
// (link-checks, page-facts, requirements). No network: a fake fetch routes by the body action.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const { createClient, audithelmConfig } = require("../src/core/audithelm");
const { AUDITHELM_TOOLS } = require("../src/mcp/audithelmTools");
const { run } = require("../src/cli/audithelmCommand");
const credentials = require("../src/core/audithelmCredentials");
const { tmpWorkspace } = require("./helpers");

const ENV = { AUDITHELM_CP_USER: "u", AUDITHELM_CP_PASS: "p", AUDITHELM_API_KEY: "ahk_test" };
const NO_KEYCHAIN = { getPassword: () => null, setPassword: () => {}, deletePassword: () => false };
const NO_LOGIN = () => ({ password: null, source: null });

function fakeFetch(routes = {}) {
    const calls = [];
    const fetchImpl = async (url, init) => {
        const body = JSON.parse(init.body);
        calls.push({ url, init, body });
        const route = routes[body.action] || {};
        return { status: 200, text: async () => JSON.stringify(route.body || { ok: true }) };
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
    try { code = await run(argv, options); } finally {
        process.stdout.write = write.out;
        process.stderr.write = write.err;
    }
    return { code, stdout: out.join(""), stderr: err.join("") };
}

const tool = name => AUDITHELM_TOOLS.find(t => t.name === name);

const LINKS = [
    { kind: "internal", url: "https://a.test/ok", sourceUrl: "https://a.test/", state: "ok", statusCode: 200 },
    { kind: "internal", url: "https://a.test/gone", sourceUrl: "https://a.test/", state: "ok", statusCode: 404 },
    { kind: "external", url: "https://b.test/x", sourceUrl: "https://a.test/", state: "timeout", statusCode: 0 },
    { kind: "internal", url: "https://a.test/r", sourceUrl: "https://a.test/", state: "redirect_chain", statusCode: 301 },
    { kind: "internal", url: "https://a.test/fine", sourceUrl: "https://a.test/", state: "OK", statusCode: "200" }
];
const linkRoute = { getLinkChecks: { body: { ok: true, clientId: 7, checkId: 3, count: LINKS.length, truncated: false, links: LINKS } } };

const PAGES = [
    { pageUrl: "https://a.test/", htmlLang: "en", viewport: "width=device-width" },
    { pageUrl: "https://a.test/about/", htmlLang: "", viewport: "" }
];
const pageRoute = { getPageFacts: { body: { ok: true, clientId: 7, checkId: 3, count: 2, truncated: false, pages: PAGES } } };

// ---------------------------------------------------------------- client

test("linkChecks: sends getLinkChecks with clientId; brokenOnly (default) keeps non-OK state or HTTP >= 400", async () => {
    const { fetchImpl, client } = clientFor(linkRoute);
    const res = await client.linkChecks(7);
    assert.equal(fetchImpl.calls[0].body.action, "getLinkChecks");
    assert.equal(fetchImpl.calls[0].body.clientId, "7");
    assert.equal(fetchImpl.calls[0].body.apiKey, "ahk_test");
    assert.deepEqual(res.links.map(l => l.url), ["https://a.test/gone", "https://b.test/x", "https://a.test/r"]);
    assert.equal(res.count, 3);
    assert.equal(res.totalLinks, 5);
    assert.equal(res.brokenOnly, true);
    assert.equal(res.checkId, 3);

    const all = await client.linkChecks(7, { brokenOnly: false });
    assert.equal(all.count, 5);
    assert.equal(all.links.length, 5);
});

test("pageFacts: sends getPageFacts; url keeps one page (trailing slash ignored), no url keeps all", async () => {
    const { fetchImpl, client } = clientFor(pageRoute);
    const all = await client.pageFacts(7);
    assert.equal(fetchImpl.calls[0].body.action, "getPageFacts");
    assert.equal(fetchImpl.calls[0].body.clientId, "7");
    assert.equal(all.pages.length, 2);
    const one = await client.pageFacts(7, { url: "https://a.test/about" });
    assert.deepEqual(one.pages.map(p => p.pageUrl), ["https://a.test/about/"]);
    assert.equal(one.count, 1);
    const none = await client.pageFacts(7, { url: "https://a.test/missing" });
    assert.equal(none.count, 0);
    assert.equal(fetchImpl.calls.length, 3);
});

test("requirements: reqIds go as one comma-separated string; none sends no reqIds", async () => {
    const body = { ok: true, count: 1, requirements: [{ reqId: "R1", title: "Title" }] };
    const { fetchImpl, client } = clientFor({ getRequirements: { body } });
    await client.requirements(["R1", " R2 "]);
    await client.requirements("R3,R4");
    await client.requirements();
    assert.deepEqual(fetchImpl.calls.map(c => c.body.action), ["getRequirements", "getRequirements", "getRequirements"]);
    assert.equal(fetchImpl.calls[0].body.reqIds, "R1,R2");
    assert.equal(fetchImpl.calls[1].body.reqIds, "R3,R4");
    assert.equal("reqIds" in fetchImpl.calls[2].body, false);
});

test("unknown_action from an older AuditHelm becomes a clear 'update AuditHelm' error for each new action", async () => {
    const unknown = { body: { ok: false, error: "unknown_action" } };
    const { client } = clientFor({ getLinkChecks: unknown, getPageFacts: unknown, getRequirements: unknown });
    for (const [action, promise] of [
        ["getLinkChecks", client.linkChecks(7)],
        ["getPageFacts", client.pageFacts(7)],
        ["getRequirements", client.requirements(["R1"])]
    ]) {
        await assert.rejects(promise, err => {
            assert.equal(err.name, "AuditHelmError");
            assert.equal(err.code, "unknown_action");
            assert.match(err.message, new RegExp(action));
            assert.match(err.message, /deployed AuditHelm pal is older/);
            return true;
        });
    }
});

// ---------------------------------------------------------------- MCP tools

test("MCP tools: link_checks and page_facts use the linked clientId; options reach the client", async () => {
    const ws = tmpWorkspace();
    credentials.writeLink(ws, { clientId: 7, host: "a.test" });
    try {
        const { fetchImpl, client } = clientFor(Object.assign({}, linkRoute, pageRoute));
        for (const name of ["audithelm_link_checks", "audithelm_page_facts"]) {
            assert.ok(tool(name).inputShape.clientId.isOptional(), name + " clientId must be optional");
        }
        const broken = await tool("audithelm_link_checks").run({ workspaceDir: ws, audithelmClient: client }, {});
        assert.equal(broken.ok, true);
        assert.equal(broken.count, 3);
        const all = await tool("audithelm_link_checks").run({ workspaceDir: ws, audithelmClient: client }, { brokenOnly: false });
        assert.equal(all.count, 5);
        const page = await tool("audithelm_page_facts").run({ workspaceDir: ws, audithelmClient: client }, { url: "https://a.test/" });
        assert.equal(page.count, 1);
        assert.equal(JSON.parse(page.message).pages[0].htmlLang, "en");
        for (const call of fetchImpl.calls) assert.equal(call.body.clientId, "7");
    } finally {
        fs.rmSync(ws, { recursive: true, force: true });
    }
});

test("MCP tools: requirements passes reqIds; unknown_action is a toolError naming the update", async () => {
    const { fetchImpl, client } = clientFor({ getRequirements: { body: { ok: true, count: 0, requirements: [] } } });
    const out = await tool("audithelm_requirements").run({ audithelmClient: client }, { reqIds: ["R1", "R2"] });
    assert.equal(out.ok, true);
    assert.equal(fetchImpl.calls[0].body.reqIds, "R1,R2");

    const old = clientFor({ getRequirements: { body: { ok: false, error: "unknown_action" } } });
    const fail = await tool("audithelm_requirements").run({ audithelmClient: old.client }, {});
    assert.equal(fail.toolError, true);
    assert.equal(fail.error, "unknown_action");
    assert.match(fail.message, /deployed AuditHelm pal is older/);
});

// ---------------------------------------------------------------- CLI

const cliOpts = fetchImpl => ({ env: ENV, fetchImpl, keychain: NO_KEYCHAIN, resolvePassword: NO_LOGIN });

test("CLI link-checks: broken only by default, --all shows every link, linked clientId", async () => {
    const ws = tmpWorkspace();
    credentials.writeLink(ws, { clientId: 7, host: "a.test" });
    try {
        let fetchImpl = fakeFetch(linkRoute);
        let r = await cli(["link-checks", "--json", "--dir", ws], cliOpts(fetchImpl));
        assert.equal(r.code, 0, r.stderr);
        assert.equal(JSON.parse(r.stdout).count, 3);
        assert.equal(fetchImpl.calls[0].body.clientId, "7");

        fetchImpl = fakeFetch(linkRoute);
        r = await cli(["link-checks", "9", "--all", "--json", "--dir", ws], cliOpts(fetchImpl));
        assert.equal(r.code, 0, r.stderr);
        assert.equal(JSON.parse(r.stdout).count, 5);
        assert.equal(fetchImpl.calls[0].body.clientId, "9");

        r = await cli(["link-checks", "--dir", ws], cliOpts(fakeFetch(linkRoute)));
        assert.equal(r.code, 0, r.stderr);
        assert.match(r.stdout, /3 broken link\(s\) of 5/);
    } finally {
        fs.rmSync(ws, { recursive: true, force: true });
    }
});

test("CLI page-facts: --url filters to one page", async () => {
    const ws = tmpWorkspace();
    credentials.writeLink(ws, { clientId: 7, host: "a.test" });
    try {
        const r = await cli(["page-facts", "--url", "https://a.test/about/", "--json", "--dir", ws], cliOpts(fakeFetch(pageRoute)));
        assert.equal(r.code, 0, r.stderr);
        const out = JSON.parse(r.stdout);
        assert.deepEqual(out.pages.map(p => p.pageUrl), ["https://a.test/about/"]);
        const human = await cli(["page-facts", "--dir", ws], cliOpts(fakeFetch(pageRoute)));
        assert.match(human.stdout, /2 page\(s\) from check 3/);
    } finally {
        fs.rmSync(ws, { recursive: true, force: true });
    }
});

test("CLI requirements: positional reqIds are sent; unknown_action exits 1 with the update message", async () => {
    const ws = tmpWorkspace();
    try {
        const body = { ok: true, count: 1, requirements: [{ reqId: "R1", title: "Has a title", remediationHint: "Add one" }] };
        const fetchImpl = fakeFetch({ getRequirements: { body } });
        const r = await cli(["requirements", "R1", "R2", "--dir", ws], cliOpts(fetchImpl));
        assert.equal(r.code, 0, r.stderr);
        assert.equal(fetchImpl.calls[0].body.reqIds, "R1,R2");
        assert.match(r.stdout, /R1 {2}Has a title - Add one/);

        const old = fakeFetch({ getRequirements: { body: { ok: false, error: "unknown_action" } } });
        const f = await cli(["requirements", "--json", "--dir", ws], cliOpts(old));
        assert.equal(f.code, 1);
        const out = JSON.parse(f.stdout);
        assert.equal(out.error, "unknown_action");
        assert.match(out.message, /deployed AuditHelm pal is older/);
    } finally {
        fs.rmSync(ws, { recursive: true, force: true });
    }
});
