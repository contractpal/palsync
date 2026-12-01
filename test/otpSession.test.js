"use strict";
// OTP login: wire format (OTP~<code>~<user> then STP~<token>), per-(cloud,user) keychain session,
// 402 handling, and the hard rule that a code-less password login is NEVER sent for an OTP
// account (it counts toward lockout). fetch and the keychain are stubbed.
const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert");
const zlib = require("zlib");

const keychainPath = require.resolve("../src/platform/keychain");
const sessionPath = require.resolve("../src/core/session");
const credentialsPath = require.resolve("../src/auth/credentials");
const configPath = require.resolve("../src/platform/config");

const URL_ = "https://cloud.test";
const USER = "dave";
const PASS = "hunter2pw";

let records;          // "<url>|<user>" -> OTP record
let calls;            // captured fetch calls: { auth, status }
let script;           // queue of responses: number status | { status, token }
const realFetch = global.fetch;

function pingXml(token) {
    return "<com.contractpal.composer.ComposerResult><success>true</success>" +
        (token ? "<sessionAuthToken>" + token + "</sessionAuthToken>" : "") +
        "<userPath>U1</userPath></com.contractpal.composer.ComposerResult>";
}

function installFetch() {
    global.fetch = async (url, opts) => {
        const auth = Buffer.from(String(opts.headers.get("Authorization")).replace("Basic ", ""), "base64").toString();
        const next = script.shift();
        const status = typeof next === "number" ? next : (next && next.status) || 200;
        calls.push({ auth, status });
        const body = status === 200 ? zlib.gzipSync(pingXml(next && next.token)) : Buffer.alloc(0);
        return { ok: status >= 200 && status < 300, status, headers: { get: () => null }, arrayBuffer: async () => body };
    };
}

function installKeychain() {
    require.cache[keychainPath] = {
        id: keychainPath, filename: keychainPath, loaded: true,
        exports: {
            getOtpRecord: (u, n) => records.get(u + "|" + n) || { otp: false, token: null, lastUsed: 0 },
            setOtpRecord: (u, n, r) => { records.set(u + "|" + n, { ...r }); },
            deleteOtpRecord: (u, n) => { records.delete(u + "|" + n); },
            listUsernames: () => [], getPassword: () => null, setCredential: () => {}, deleteCredential: () => {}
        }
    };
}

function fresh() {
    delete require.cache[sessionPath];
    return require("../src/core/session");
}

beforeEach(() => { records = new Map(); calls = []; script = []; installKeychain(); installFetch(); });
afterEach(() => {
    global.fetch = realFetch;
    delete require.cache[keychainPath]; delete require.cache[sessionPath];
    delete require.cache[credentialsPath]; delete require.cache[configPath];
});

test("OTP login sends OTP~code~user, stores the token, and later calls use STP~token with the plain username", async () => {
    const { authenticate } = fresh();
    script.push({ token: "TOK1" });
    const s = await authenticate(URL_, USER, PASS, { otpCode: "123456" });
    assert.equal(calls[0].auth, "OTP~123456~" + USER + ":" + PASS);
    assert.equal(s.otpToken, "TOK1");
    assert.equal(s.password, PASS, "real password stays on the session for the other consumers");
    assert.deepEqual(records.get(URL_ + "|" + USER).token, "TOK1");
    assert.equal(records.get(URL_ + "|" + USER).otp, true);

    script.push({ token: "TOK1" });
    const { CloudPistonAPIManager } = require("../lib/apiManager");
    await CloudPistonAPIManager.authenticate(s);
    assert.equal(calls[1].auth, USER + ":STP~TOK1");
});

test("a later process reuses the stored token without a code (shared keychain record)", async () => {
    const { authenticate } = fresh();
    records.set(URL_ + "|" + USER, { otp: true, token: "TOK9", lastUsed: Date.now() });
    script.push({ token: "TOK9" });
    const s = await authenticate(URL_, USER, PASS);
    assert.equal(calls[0].auth, USER + ":STP~TOK9");
    assert.equal(s.otpToken, "TOK9");
});

test("server issues no token for a coded login => account is not treated as OTP and uses the password", async () => {
    const { authenticate } = fresh();
    script.push({});                   // success, no sessionAuthToken
    const s = await authenticate(URL_, USER, PASS, { otpCode: "123456" });
    assert.equal(s.otpToken, undefined);
    assert.equal(records.has(URL_ + "|" + USER), false);
    script.push({});
    const { CloudPistonAPIManager } = require("../lib/apiManager");
    await CloudPistonAPIManager.authenticate(s);
    assert.equal(calls[1].auth, USER + ":" + PASS);
});

test("OTP-flagged account with no session: OTP_REQUIRED and NO network call", async () => {
    const { authenticate } = fresh();
    records.set(URL_ + "|" + USER, { otp: true, token: null, lastUsed: 0 });
    await assert.rejects(() => authenticate(URL_, USER, PASS), (e) => e.code === "OTP_REQUIRED");
    assert.equal(calls.length, 0);
});

test("stored token idle past the stale threshold: OTP_REQUIRED and NO network call", async () => {
    const { authenticate, STALE_MS } = fresh();
    records.set(URL_ + "|" + USER, { otp: true, token: "OLD", lastUsed: Date.now() - STALE_MS - 1000 });
    await assert.rejects(() => authenticate(URL_, USER, PASS), (e) => e.code === "OTP_REQUIRED");
    assert.equal(calls.length, 0);
});

test("a malformed code is rejected locally and never sent", async () => {
    const { authenticate } = fresh();
    await assert.rejects(() => authenticate(URL_, USER, PASS, { otpCode: "12ab" }), /digits only/);
    assert.equal(calls.length, 0);
});

test("a rejected coded login throws OTP_FAILED (not a generic bad-password error)", async () => {
    const { authenticate } = fresh();
    script.push(401);
    await assert.rejects(() => authenticate(URL_, USER, PASS, { otpCode: "123456" }), (e) => e.code === "OTP_FAILED");
});

test("402: throws OTP_REQUIRED, drops the dead token, and the NEXT call never falls back to the password", async () => {
    const { authenticate } = fresh();
    records.set(URL_ + "|" + USER, { otp: true, token: "TOK1", lastUsed: Date.now() });
    script.push({ token: "TOK1" });
    const s = await authenticate(URL_, USER, PASS);
    const { CloudPistonAPIManager } = require("../lib/apiManager");

    script.push(402);
    await assert.rejects(() => CloudPistonAPIManager.getProfileList(s), (e) => e.code === "OTP_REQUIRED");
    const after402 = calls.length;
    assert.equal(records.get(URL_ + "|" + USER).token, null, "dead token removed from the keychain");
    assert.equal(records.get(URL_ + "|" + USER).otp, true, "otp flag kept");

    // Second call: must fail locally — no request carrying the bare password.
    await assert.rejects(() => CloudPistonAPIManager.getProfileList(s), (e) => e.code === "OTP_REQUIRED");
    assert.equal(calls.length, after402, "no network call after a 402");
    assert.ok(calls.every(c => !c.auth.endsWith(":" + PASS)), "password never sent for an OTP account");
});

test("402 while another process already stored a newer token: adopt it and retry once, no prompt", async () => {
    const { authenticate } = fresh();
    records.set(URL_ + "|" + USER, { otp: true, token: "TOK1", lastUsed: Date.now() });
    script.push({ token: "TOK1" });
    const s = await authenticate(URL_, USER, PASS);
    const { CloudPistonAPIManager } = require("../lib/apiManager");

    records.set(URL_ + "|" + USER, { otp: true, token: "TOK2", lastUsed: Date.now() });  // peer re-logged in
    script.push(402, { token: "TOK2" });
    const r = await CloudPistonAPIManager.authenticate(s);
    assert.equal(r.success, true);
    assert.equal(calls[calls.length - 1].auth, USER + ":STP~TOK2");
    assert.equal(s.otpToken, "TOK2");
});

test("lastUsed is refreshed at most once per throttle window, and never clobbers a newer token", async () => {
    let t = 1_000_000;
    const { authenticate, TOUCH_MS } = fresh();
    records.set(URL_ + "|" + USER, { otp: true, token: "TOK1", lastUsed: t });
    script.push({ token: "TOK1" });
    const s = await authenticate(URL_, USER, PASS, { now: () => t });
    const { CloudPistonAPIManager } = require("../lib/apiManager");

    t += 1000; script.push({ token: "TOK1" });
    await CloudPistonAPIManager.authenticate(s);
    assert.equal(records.get(URL_ + "|" + USER).lastUsed, 1_000_000, "within window: not rewritten");

    t += TOUCH_MS; script.push({ token: "TOK1" });
    await CloudPistonAPIManager.authenticate(s);
    assert.equal(records.get(URL_ + "|" + USER).lastUsed, t, "after window: refreshed");

    records.set(URL_ + "|" + USER, { otp: true, token: "TOKNEW", lastUsed: 5 });
    t += TOUCH_MS; script.push({ token: "TOK1" });
    await CloudPistonAPIManager.authenticate(s);
    assert.equal(records.get(URL_ + "|" + USER).token, "TOKNEW");
    assert.equal(records.get(URL_ + "|" + USER).lastUsed, 5, "newer login's record untouched");
});

// ---- credentials.login() integration --------------------------------------------------------

function loadCredentials(authenticateImpl, keychainCalls) {
    delete require.cache[credentialsPath];
    require.cache[keychainPath] = {
        id: keychainPath, filename: keychainPath, loaded: true,
        exports: {
            listUsernames: () => [USER], getPassword: () => PASS,
            setCredential: (...a) => keychainCalls.push(["set", ...a]),
            deleteCredential: (...a) => keychainCalls.push(["delete", ...a])
        }
    };
    require.cache[sessionPath] = { id: sessionPath, filename: sessionPath, loaded: true, exports: { authenticate: authenticateImpl } };
    require.cache[configPath] = { id: configPath, filename: configPath, loaded: true, exports: { get: (k, d) => d, set: () => {} } };
    return require(credentialsPath);
}

test("login(): OTP_REQUIRED prompts for a code, retries with it, and keeps the stored password", async () => {
    const kc = [];
    const seen = [];
    const { login } = loadCredentials(async (u, n, p, o) => {
        seen.push(o && o.otpCode);
        if (!o) { const e = new Error("otp"); e.code = "OTP_REQUIRED"; throw e; }
        return { username: n };
    }, kc);
    const prompts = { askOtp: async () => "654321", askPassword: async () => { throw new Error("must not re-ask password"); } };
    const r = await login({ cloudUrl: URL_, username: USER, prompts });
    assert.deepEqual(seen, [undefined, "654321"]);
    assert.equal(r.username, USER);
    assert.ok(!kc.some(c => c[0] === "delete"), "stored password must survive an OTP prompt");
});

test("login({otp:true}) asks for the code before any server contact", async () => {
    const kc = [];
    const seen = [];
    const { login } = loadCredentials(async (u, n, p, o) => { seen.push(o && o.otpCode); return { username: n }; }, kc);
    await login({ cloudUrl: URL_, username: USER, otp: true, prompts: { askOtp: async () => "111222" } });
    assert.deepEqual(seen, ["111222"]);
});

test("login(): two rejected codes stop (lockout guard) and never delete the password", async () => {
    const kc = [];
    let n = 0;
    const { login } = loadCredentials(async () => { n++; const e = new Error("bad"); e.code = "OTP_FAILED"; throw e; }, kc);
    const origErr = process.stderr.write; process.stderr.write = () => true;
    try {
        await assert.rejects(() => login({ cloudUrl: URL_, username: USER, otp: true, prompts: { askOtp: async () => "000000" } }),
            (e) => e.code === "OTP_FAILED");
    } finally { process.stderr.write = origErr; }
    assert.equal(n, 2);
    assert.ok(!kc.some(c => c[0] === "delete"));
});
