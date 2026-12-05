"use strict";
// AuditHelm saved login (keychain), config resolution order, per-workspace link, status, and the
// optional clientId. The keychain and fetch are fakes: no OS keychain, no network.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const { run } = require("../src/cli/audithelmCommand");
const { audithelmConfig, DEFAULT_ENDPOINT } = require("../src/core/audithelm");
const { AUDITHELM_TOOLS } = require("../src/mcp/audithelmTools");
const credentials = require("../src/core/audithelmCredentials");
const { tmpWorkspace } = require("./helpers");

const API_KEY = "ahk_secret_key_123";
const USER = "ws-user-secret";
const PASS = "ws-pass-secret";
const CP_PASS = "palsync-login-password";
const ENV = { AUDITHELM_CP_USER: "u", AUDITHELM_CP_PASS: "p", AUDITHELM_API_KEY: "ahk_env" };
const NO_LOGIN = () => ({ password: null, source: null });

function fakeKeychain() {
    const store = new Map();
    return {
        store,
        setCredential(url, user, pw) { store.set(url + "|" + user, pw); },
        getPassword(url, user) { return store.has(url + "|" + user) ? store.get(url + "|" + user) : null; },
        deleteCredential(url, user) { store.delete(url + "|" + user); }
    };
}

const throwingKeychain = {
    getPassword() { throw new Error("OS keychain unavailable (read): no Secret Service."); },
    setCredential() { throw new Error("OS keychain unavailable (store)."); },
    deleteCredential() { throw new Error("OS keychain unavailable (delete)."); }
};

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

// Runs the CLI with stdout/stderr captured.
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

function listFiles(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...listFiles(abs));
        else out.push(abs);
    }
    return out.sort();
}

// ---------------------------------------------------------------- AC-1 login / logout

test("login --api-key-file saves the key in the keychain under 'audithelm' and prints names only", async () => {
    const ws = tmpWorkspace({ "key.txt": API_KEY + "\n", "user.txt": USER + "\n", "pass.txt": PASS });
    const keychain = fakeKeychain();
    const before = listFiles(ws);
    const argv = ["login", "--api-key-file", path.join(ws, "key.txt"), "--user-file", path.join(ws, "user.txt"), "--pass-file", path.join(ws, "pass.txt")];
    for (const a of argv) {
        for (const secret of [API_KEY, USER, PASS]) assert.ok(!a.includes(secret), "argv carries a secret value");
    }
    const r = await cli(argv, { keychain, cwd: ws });

    assert.equal(r.code, 0, r.stderr);
    assert.equal(keychain.store.get("audithelm|apiKey"), API_KEY);
    assert.equal(keychain.store.get("audithelm|user"), USER);
    assert.equal(keychain.store.get("audithelm|pass"), PASS);
    for (const secret of [API_KEY, USER, PASS]) {
        assert.ok(!r.stdout.includes(secret) && !r.stderr.includes(secret), "a secret was printed");
    }
    assert.match(r.stdout, /apiKey, user, pass/);
    assert.deepEqual(listFiles(ws), before, "login wrote a file");
    fs.rmSync(ws, { recursive: true, force: true });
});

test("login takes the key from the hidden prompt when no file is given; a secret flag value is refused", async () => {
    const keychain = fakeKeychain();
    const r = await cli(["login"], { keychain, readSecret: async () => API_KEY });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(keychain.store.get("audithelm|apiKey"), API_KEY);
    assert.ok(!r.stdout.includes(API_KEY));

    const bad = await cli(["login", "--api-key", API_KEY], { keychain: fakeKeychain() });
    assert.equal(bad.code, 2);
    assert.ok(!bad.stdout.includes(API_KEY) && !bad.stderr.includes(API_KEY), "a refused secret was echoed");
});

test("login refuses a non-ahk_ key and a lone --user-file without saving anything", async () => {
    const ws = tmpWorkspace({ "key.txt": "not-a-key", "good.txt": API_KEY, "user.txt": USER });
    const keychain = fakeKeychain();
    const r1 = await cli(["login", "--api-key-file", path.join(ws, "key.txt")], { keychain });
    assert.equal(r1.code, 1);
    assert.ok(!r1.stderr.includes("not-a-key"));
    const r2 = await cli(["login", "--api-key-file", path.join(ws, "good.txt"), "--user-file", path.join(ws, "user.txt")], { keychain });
    assert.equal(r2.code, 1);
    assert.equal(keychain.store.size, 0);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("login keeps leading, inner, and trailing spaces in secrets and strips only one trailing newline", async () => {
    const pass = "  pa ss word  ";
    const user = " site user";
    const keyWithSpace = API_KEY + " x ";
    const ws = tmpWorkspace({ "key.txt": keyWithSpace + "\r\n", "user.txt": user + "\n", "pass.txt": pass + "\n\n" });
    const keychain = fakeKeychain();
    const r = await cli(["login", "--api-key-file", path.join(ws, "key.txt"), "--user-file", path.join(ws, "user.txt"), "--pass-file", path.join(ws, "pass.txt")], { keychain });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(keychain.store.get("audithelm|apiKey"), keyWithSpace);
    assert.equal(keychain.store.get("audithelm|user"), user);
    assert.equal(keychain.store.get("audithelm|pass"), pass + "\n", "only one trailing newline is stripped");

    const prompted = fakeKeychain();
    const r2 = await cli(["login"], { keychain: prompted, readSecret: async () => keyWithSpace + "\n" });
    assert.equal(r2.code, 0, r2.stderr);
    assert.equal(prompted.store.get("audithelm|apiKey"), keyWithSpace);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("logout removes every saved value", async () => {
    const keychain = fakeKeychain();
    credentials.save({ apiKey: API_KEY, user: USER, pass: PASS, endpoint: "https://x.test/api" }, { keychain });
    assert.equal(keychain.store.size, 4);
    const r = await cli(["logout"], { keychain });
    assert.equal(r.code, 0);
    assert.equal(keychain.store.size, 0);
});

// ---------------------------------------------------------------- AC-2 config resolution

test("audithelmConfig: env wins over the keychain for every value", () => {
    const keychain = fakeKeychain();
    credentials.save({ apiKey: API_KEY, user: USER, pass: PASS, endpoint: "https://kc.test/api" }, { keychain });
    const c = audithelmConfig(Object.assign({ AUDITHELM_ENDPOINT: "https://env.test/api" }, ENV), { keychain, resolvePassword: NO_LOGIN });
    assert.equal(c.apiKey, "ahk_env");
    assert.equal(c.user, "u");
    assert.equal(c.endpoint, "https://env.test/api");
    assert.deepEqual(c.sources, { endpoint: "env", user: "env", pass: "env", apiKey: "env" });
    assert.deepEqual(c.missing, []);
});

test("audithelmConfig: the keychain fills values the env does not set", () => {
    const keychain = fakeKeychain();
    credentials.save({ apiKey: API_KEY, user: USER, pass: PASS }, { keychain });
    const c = audithelmConfig({}, { keychain, resolvePassword: NO_LOGIN, workspaceDir: tmpWorkspace() });
    assert.equal(c.apiKey, API_KEY);
    assert.equal(c.user, USER);
    assert.equal(c.pass, PASS);
    assert.equal(c.endpoint, DEFAULT_ENDPOINT);
    assert.deepEqual(c.sources, { endpoint: "default", user: "keychain", pass: "keychain", apiKey: "keychain" });
    assert.deepEqual(c.missing, []);
});

test("audithelmConfig: with no saved user/pass, the workspace palsync login gives user and pass", () => {
    const keychain = fakeKeychain();
    credentials.save({ apiKey: API_KEY }, { keychain });
    const ws = tmpWorkspace({ ".palsync.json": JSON.stringify({ cloudUrl: "https://cloud.test", username: "sam@site" }) });
    const seen = [];
    const resolvePassword = (url, username) => { seen.push([url, username]); return { password: CP_PASS, source: "keychain" }; };
    const c = audithelmConfig({}, { keychain, resolvePassword, workspaceDir: ws });
    assert.deepEqual(seen, [["https://cloud.test", "sam@site"]]);
    assert.equal(c.user, "sam@site");
    assert.equal(c.pass, CP_PASS);
    assert.equal(c.sources.user, "palsync-login");
    assert.equal(c.sources.pass, "palsync-login");
    assert.deepEqual(c.missing, []);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("audithelmConfig: PALSYNC_WORKSPACE picks the workspace for the palsync-login fallback", () => {
    const ws = tmpWorkspace({ ".palsync.json": JSON.stringify({ cloudUrl: "https://cloud.test", username: "who" }) });
    const c = audithelmConfig({ PALSYNC_WORKSPACE: ws, AUDITHELM_API_KEY: "ahk_env" }, {
        keychain: fakeKeychain(), resolvePassword: () => ({ password: CP_PASS, source: "env:CP_PASS" })
    });
    assert.equal(c.user, "who");
    assert.deepEqual(c.missing, []);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("audithelmConfig: a throwing keychain does not throw; env still works and missing is reported", () => {
    const c1 = audithelmConfig({ AUDITHELM_API_KEY: "ahk_env" }, { keychain: throwingKeychain, resolvePassword: NO_LOGIN, workspaceDir: tmpWorkspace() });
    assert.deepEqual(c1.missing, ["AUDITHELM_CP_USER", "AUDITHELM_CP_PASS"]);
    assert.ok(c1.keychainError);
    const c2 = audithelmConfig(ENV, { keychain: throwingKeychain });
    assert.deepEqual(c2.missing, []);
    const throwingLogin = () => { throw new Error("boom"); };
    const ws = tmpWorkspace({ ".palsync.json": JSON.stringify({ cloudUrl: "https://c", username: "x" }) });
    const c3 = audithelmConfig({}, { keychain: throwingKeychain, resolvePassword: throwingLogin, workspaceDir: ws });
    assert.equal(c3.sources.user, "missing");
});

// ---------------------------------------------------------------- AC-3 link / status

const CLIENTS = {
    listClients: {
        body: {
            ok: true, count: 3, clients: [
                { clientId: 7, name: "Example", host: "Example.com", status: "Active" },
                { clientId: 8, name: "Other", host: "other.org", status: "Active" },
                { clientId: 9, name: "Dup A", host: "dup.net", status: "Active" },
                { clientId: 10, name: "Dup B", host: "www.dup.net", status: "Active" }
            ]
        }
    }
};

test("link --domain www.example.com links the single matching client", async () => {
    const ws = tmpWorkspace();
    const fetchImpl = fakeFetch(CLIENTS);
    const r = await cli(["link", "--domain", "www.example.com", "--dir", ws], { env: ENV, fetchImpl, keychain: fakeKeychain() });
    assert.equal(r.code, 0, r.stderr);
    const link = JSON.parse(fs.readFileSync(path.join(ws, ".palsync", "audithelm.json"), "utf8"));
    assert.deepEqual(link, { clientId: 7, host: "Example.com" });
    fs.rmSync(ws, { recursive: true, force: true });
});

test("link --domain exits non-zero and lists candidates on zero or several matches", async () => {
    const ws = tmpWorkspace();
    const none = await cli(["link", "--domain", "nomatch.com", "--dir", ws], { env: ENV, fetchImpl: fakeFetch(CLIENTS), keychain: fakeKeychain() });
    assert.notEqual(none.code, 0);
    assert.match(none.stderr, /No AuditHelm client matches/);
    assert.match(none.stderr, /7 {2}Example/);
    const many = await cli(["link", "--domain", "DUP.net", "--dir", ws], { env: ENV, fetchImpl: fakeFetch(CLIENTS), keychain: fakeKeychain() });
    assert.notEqual(many.code, 0);
    assert.match(many.stderr, /Several/);
    assert.match(many.stderr, /9 {2}Dup A/);
    assert.match(many.stderr, /10 {2}Dup B/);
    assert.ok(!fs.existsSync(path.join(ws, ".palsync", "audithelm.json")));
    fs.rmSync(ws, { recursive: true, force: true });
});

test("link <clientId> writes the link with no network call", async () => {
    const ws = tmpWorkspace();
    const fetchImpl = fakeFetch(CLIENTS);
    const r = await cli(["link", "12", "--dir", ws], { env: ENV, fetchImpl, keychain: fakeKeychain() });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(fetchImpl.calls.length, 0);
    assert.deepEqual(credentials.readLink(ws), { clientId: 12, host: null });
    fs.rmSync(ws, { recursive: true, force: true });
});

test("status --json reports sources, endpoint and the linked client, never a secret value", async () => {
    const ws = tmpWorkspace();
    credentials.writeLink(ws, { clientId: 7, host: "example.com" });
    const keychain = fakeKeychain();
    credentials.save({ apiKey: API_KEY, user: USER, pass: PASS }, { keychain });
    const r = await cli(["status", "--json", "--dir", ws], { env: {}, keychain, resolvePassword: NO_LOGIN });
    assert.equal(r.code, 0);
    const s = JSON.parse(r.stdout);
    assert.equal(s.configured, true);
    assert.equal(s.endpoint, DEFAULT_ENDPOINT);
    assert.deepEqual(s.sources, { endpoint: "default", user: "keychain", pass: "keychain", apiKey: "keychain" });
    assert.equal(s.linkedClientId, 7);
    for (const secret of [API_KEY, USER, PASS]) assert.ok(!r.stdout.includes(secret), "status printed a secret");

    const empty = await cli(["status", "--json", "--dir", ws], { env: {}, keychain: throwingKeychain, resolvePassword: NO_LOGIN });
    const e = JSON.parse(empty.stdout);
    assert.equal(e.configured, false);
    assert.equal(e.sources.apiKey, "missing");
    assert.equal(e.keychain, "unavailable");
    fs.rmSync(ws, { recursive: true, force: true });
});

// ---------------------------------------------------------------- AC-4 optional clientId

test("CLI: a missing clientId uses the linked one; with no link it is invalid_input naming link", async () => {
    const ws = tmpWorkspace();
    credentials.writeLink(ws, { clientId: 7, host: "example.com" });
    for (const sub of ["crawl-pages", "dataforseo", "recheck", "striking-distance", "triage", "link-checks", "page-facts"]) {
        const fetchImpl = fakeFetch({ getSearchConsole: { body: { ok: true, searchConsole: null } } });
        const r = await cli([sub, "--json", "--dir", ws], { env: ENV, fetchImpl, keychain: fakeKeychain() });
        assert.equal(r.code, 0, sub + ": " + r.stderr + r.stdout);
        assert.ok(fetchImpl.calls.length > 0);
        for (const call of fetchImpl.calls) assert.equal(call.body.clientId, "7", sub);
    }
    const bare = tmpWorkspace();
    const fetchImpl = fakeFetch();
    const r = await cli(["triage", "--json", "--dir", bare], { env: ENV, fetchImpl, keychain: fakeKeychain() });
    assert.equal(r.code, 2);
    const out = JSON.parse(r.stdout);
    assert.equal(out.error, "invalid_input");
    assert.match(out.message, /palsync audithelm link/);
    assert.equal(fetchImpl.calls.length, 0);
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(bare, { recursive: true, force: true });
});

test("MCP tools: a missing clientId uses the workspace link; with none it is invalid_input naming link", async () => {
    const { createClient } = require("../src/core/audithelm");
    const ws = tmpWorkspace();
    credentials.writeLink(ws, { clientId: 5, host: "example.com" });
    for (const name of ["audithelm_triage", "audithelm_striking_distance", "audithelm_crawl_pages", "audithelm_dataforseo", "audithelm_keyword_metrics", "audithelm_keyword_ideas", "audithelm_recheck", "audithelm_link_checks", "audithelm_page_facts"]) {
        const fetchImpl = fakeFetch({ getSearchConsole: { body: { ok: true, searchConsole: null } } });
        const client = createClient({ config: audithelmConfig(ENV), fetchImpl });
        const tool = AUDITHELM_TOOLS.find(t => t.name === name);
        assert.ok(tool.inputShape.clientId.isOptional(), name + " clientId must be optional");
        const args = name === "audithelm_keyword_metrics" ? { keywords: ["seo audit"] }
            : name === "audithelm_keyword_ideas" ? { mode: "seeds", seeds: ["seo audit"] } : {};
        const out = await tool.run({ workspaceDir: ws, audithelmClient: client }, args);
        assert.equal(out.ok, true, name + ": " + out.message);
        for (const call of fetchImpl.calls) assert.equal(call.body.clientId, "5", name);
    }
    const bare = tmpWorkspace();
    const fetchImpl = fakeFetch();
    const client = createClient({ config: audithelmConfig(ENV), fetchImpl });
    const out = await AUDITHELM_TOOLS.find(t => t.name === "audithelm_triage").run({ workspaceDir: bare, audithelmClient: client }, {});
    assert.equal(out.toolError, true);
    assert.equal(out.error, "invalid_input");
    assert.match(out.message, /palsync audithelm link/);
    assert.equal(fetchImpl.calls.length, 0);
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(bare, { recursive: true, force: true });
});
