"use strict";
// OTP is per ACCOUNT (two accounts on one URL can differ), plus the pal_otp_login tool.
// Config dir is redirected to a temp folder so nothing touches the real ~/.palsync.
const { test, beforeEach, afterEach } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const keychainPath = require.resolve("../src/platform/keychain");
const sessionPath = require.resolve("../src/core/session");
const credStorePath = require.resolve("../src/auth/credentialStore");
const palsyncfilePath = require.resolve("../src/core/palsyncfile");

const CLOUD = "https://cloud.test";
const USER = "dave";
let dir, prevDir, records, fetchCalls;
const realFetch = global.fetch;

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "palsync-otp-"));
    prevDir = process.env.PALSYNC_CONFIG_DIR;
    process.env.PALSYNC_CONFIG_DIR = dir;
    records = new Map(); fetchCalls = 0;
    require.cache[keychainPath] = {
        id: keychainPath, filename: keychainPath, loaded: true,
        exports: {
            getOtpRecord: (u, n) => records.get(u + "|" + n) || { otp: false, token: null, lastUsed: 0 },
            setOtpRecord: (u, n, r) => { records.set(u + "|" + n, { ...r }); },
            deleteOtpRecord: (u, n) => { records.delete(u + "|" + n); },
            listUsernames: () => [], getPassword: () => null, setCredential: () => {}, deleteCredential: () => {}
        }
    };
    delete require.cache[sessionPath];
});
afterEach(() => {
    if (prevDir === undefined) delete process.env.PALSYNC_CONFIG_DIR; else process.env.PALSYNC_CONFIG_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
    global.fetch = realFetch;
    for (const p of [keychainPath, sessionPath, credStorePath, palsyncfilePath]) delete require.cache[p];
});

test("two accounts on ONE url: the OTP-flagged one asks for a code, the other logs in with its password", async () => {
    // The reason OTP is per account, not per cloud: a shared URL can hold an OTP account and a plain one.
    const zlib = require("zlib");
    const sent = [];
    global.fetch = async (url, opts) => {
        sent.push(Buffer.from(String(opts.headers.get("Authorization")).replace("Basic ", ""), "base64").toString());
        const xml = "<com.contractpal.composer.ComposerResult><success>true</success><userPath>U1</userPath></com.contractpal.composer.ComposerResult>";
        return { ok: true, status: 200, headers: { get: () => null }, arrayBuffer: async () => zlib.gzipSync(xml) };
    };
    records.set(CLOUD + "|claude", { otp: true, token: null, lastUsed: 0 });
    const { authenticate, otpState } = require("../src/core/session");

    assert.deepEqual(otpState(CLOUD, "claude"), { otp: true, live: false });
    assert.deepEqual(otpState(CLOUD, USER), { otp: false, live: false });

    await assert.rejects(() => authenticate(CLOUD, "claude", "pw-claude"), (e) => e.code === "OTP_REQUIRED" && /^OTP Code Required:/.test(e.message));
    assert.equal(sent.length, 0, "the flagged account sent nothing — no code-less password attempt");

    const s = await authenticate(CLOUD, USER, "pw-dave");
    assert.ok(!s.otpAccount, "not treated as an OTP session");
    assert.deepEqual(sent, [USER + ":pw-dave"], "the other account on the same URL logs in normally");
});

test("getClouds() has no OTP property: it is not a cloud setting", () => {
    const { getClouds } = require("../src/auth/credentials");
    for (const c of getClouds()) assert.equal("otp" in c, false);
});

test("the OTP Code Required message tells the agent to ask the user and use pal_otp_login", () => {
    const { OtpRequiredError } = require("../lib/otpError");
    const m = new OtpRequiredError(CLOUD, USER, "session expired").message;
    assert.match(m, /^OTP Code Required: dave @ https:\/\/cloud\.test \(session expired\)/);
    assert.match(m, /Ask the user/);
    assert.match(m, /pal_otp_login/);
});

// ---- pal_otp_login ------------------------------------------------------------------------

function loadTool({ password = "pw-secret", authenticate }) {
    require.cache[palsyncfilePath] = {
        id: palsyncfilePath, filename: palsyncfilePath, loaded: true,
        exports: { read: async () => ({ cloudUrl: CLOUD, username: USER }) }
    };
    require.cache[credStorePath] = {
        id: credStorePath, filename: credStorePath, loaded: true,
        exports: { resolvePassword: () => ({ password }), credentialError: (u, n) => new Error("No CloudPiston password found for " + n) }
    };
    require.cache[sessionPath] = { id: sessionPath, filename: sessionPath, loaded: true, exports: { authenticate } };
    delete require.cache[require.resolve("../src/mcp/tools")];
    return require("../src/mcp/tools").TOOLS.find(t => t.name === "pal_otp_login");
}

test("pal_otp_login: needs no ctx, logs in with the code, and never echoes it", async () => {
    const seen = [];
    const tool = loadTool({ authenticate: async (u, n, p, o) => { seen.push({ u, n, p, o }); return {}; } });
    assert.equal(tool.needsCtx, false);
    const res = await tool.run({ workspaceDir: dir }, { code: " 482913 " });
    assert.deepEqual(seen, [{ u: CLOUD, n: USER, p: "pw-secret", o: { otpCode: "482913" } }]);
    assert.equal(res.loggedIn, true);
    assert.ok(!JSON.stringify(res).includes("482913"), "the code must not be echoed back");
});

test("pal_otp_login: a rejected code is a tool error telling the agent NOT to retry", async () => {
    const tool = loadTool({ authenticate: async () => { throw Object.assign(new Error("Login with a one-time code failed."), { code: "OTP_FAILED" }); } });
    const res = await tool.run({ workspaceDir: dir }, { code: "111111" });
    assert.equal(res.toolError, true);
    assert.match(res.message, /Do not retry on your own/);
    assert.ok(!JSON.stringify(res).includes("111111"));
});

test("pal_otp_login: no saved password is a clear tool error and sends nothing", async () => {
    let called = false;
    const tool = loadTool({ password: null, authenticate: async () => { called = true; } });
    const res = await tool.run({ workspaceDir: dir }, { code: "123456" });
    assert.equal(res.toolError, true);
    assert.equal(called, false);
});

