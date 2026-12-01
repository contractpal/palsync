"use strict";
// Chip's main-process OTP broker (gui/src/main/otp.js): one shared prompt per account, a two-wrong-
// codes stop (each wrong code counts toward server lockout), the authenticate fallback, the
// agent-start preflight, and the keepalive. palsync's session/credentialStore are stubbed.
const { test, beforeEach, afterEach, after } = require("node:test");
const assert = require("node:assert");
const Module = require("node:module");
const path = require("node:path");

// gui/src/main/otp.js requires "palsync/..." (the GUI's `file:..` dependency). That link only exists
// after `npm install` inside gui/, which CI's plain checkout doesn't do — so resolve "palsync/..." to
// the repo root here, exactly as the link would.
const ROOT = path.join(__dirname, "..");
const realResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
    if (typeof request === "string" && request.startsWith("palsync/")) request = path.join(ROOT, request.slice("palsync/".length));
    return realResolve.call(this, request, ...rest);
};
after(() => { Module._resolveFilename = realResolve; });

const sessionPath = require.resolve("../src/core/session");
const credPath = require.resolve("../src/auth/credentialStore");
const otpPath = require.resolve("../gui/src/main/otp");

const CLOUD = "https://cloud.test";
const USER = "dave";

let state;     // per-test controllable stub state
let events;    // [channel, payload] sent to the renderer
let otp;

function load() {
    delete require.cache[otpPath];
    require.cache[sessionPath] = {
        id: sessionPath, filename: sessionPath, loaded: true,
        exports: {
            authenticate: async (url, user, pw, opts) => { state.authCalls.push({ url, user, pw, opts }); return state.authenticate(url, user, pw, opts); },
            otpState: (url, user) => state.otpState(url, user),
            setOtpAccount: () => {}
        }
    };
    require.cache[credPath] = {
        id: credPath, filename: credPath, loaded: true,
        exports: { resolvePassword: () => ({ password: state.password }) }
    };
    otp = require(otpPath);
    otp.init({ send: (ch, p) => events.push([ch, p]), focus: () => { state.focused++; } });
}

const coded = (code) => state.authCalls.filter(c => c.opts && c.opts.otpCode === code).length;
const err = (code, msg) => Object.assign(new Error(msg || code), { code });

beforeEach(() => {
    events = [];
    state = {
        password: "pw-secret", authCalls: [], focused: 0,
        otpState: () => ({ otp: true, live: false }),
        authenticate: async (u, n, p, o) => ({ username: n, otpToken: "TOK", viaCode: !!(o && o.otpCode) })
    };
    load();
});
afterEach(() => {
    otp.stopKeepalive();
    delete require.cache[otpPath]; delete require.cache[sessionPath]; delete require.cache[credPath];
});

test("two askers for the same account share ONE prompt and both get the session", async () => {
    const a = otp.requestLogin(CLOUD, USER, "agent start");
    const b = otp.requestLogin(CLOUD, USER, "ribbon");
    const prompts = events.filter(e => e[0] === "otp:prompt");
    assert.equal(prompts.length, 1);
    assert.equal(state.focused, 1, "window brought to front once");
    const r = await otp.submit(prompts[0][1].id, "123456");
    assert.deepEqual(r, { ok: true });
    const [sa, sb] = await Promise.all([a, b]);
    assert.equal(sa.viaCode, true);
    assert.strictEqual(sa, sb);
    assert.equal(events.filter(e => e[0] === "otp:close").length, 1);
});

test("the code and password reach authenticate; the code is never stored by the broker", async () => {
    const p = otp.requestLogin(CLOUD, USER);
    const id = events.find(e => e[0] === "otp:prompt")[1].id;
    await otp.submit(id, " 654321 ");
    await p;
    assert.deepEqual(state.authCalls[0], { url: CLOUD, user: USER, pw: "pw-secret", opts: { otpCode: "654321" } });
});

test("two rejected codes close the prompt and reject with OTP_FAILED (lockout guard)", async () => {
    state.authenticate = async () => { throw err("OTP_FAILED", "bad code"); };
    const p = otp.requestLogin(CLOUD, USER);
    p.catch(() => {});
    const id = events.find(e => e[0] === "otp:prompt")[1].id;

    const r1 = await otp.submit(id, "111111");
    assert.equal(r1.ok, false);
    assert.equal(r1.closed, undefined, "first rejection leaves the prompt open for one more try");

    const r2 = await otp.submit(id, "222222");
    assert.equal(r2.ok, false);
    assert.equal(r2.closed, true);
    await assert.rejects(p, (e) => e.code === "OTP_FAILED");
    assert.equal(state.authCalls.length, 2, "exactly two server attempts");

    const r3 = await otp.submit(id, "333333");
    assert.equal(r3.closed, true);
    assert.equal(state.authCalls.length, 2, "a closed prompt can never trigger a third attempt");
});

test("a malformed code is not counted as an attempt", async () => {
    state.authenticate = async (u, n, p, o) => { if (o.otpCode === "12ab") throw new Error("The one-time code must be digits only (e.g. 123456)."); return { ok: 1 }; };
    const p = otp.requestLogin(CLOUD, USER);
    const id = events.find(e => e[0] === "otp:prompt")[1].id;
    for (let i = 0; i < 3; i++) assert.equal((await otp.submit(id, "12ab")).ok, false);
    assert.deepEqual(await otp.submit(id, "123456"), { ok: true });
    await p;
});

test("cancel rejects every waiter with OTP_CANCELLED and closes the prompt", async () => {
    const a = otp.requestLogin(CLOUD, USER); a.catch(() => {});
    const b = otp.requestLogin(CLOUD, USER); b.catch(() => {});
    const id = events.find(e => e[0] === "otp:prompt")[1].id;
    otp.cancel(id);
    await assert.rejects(a, (e) => e.code === "OTP_CANCELLED");
    await assert.rejects(b, (e) => e.code === "OTP_CANCELLED");
    assert.ok(events.some(e => e[0] === "otp:close"));
});

test("no saved password: the prompt closes with a clear error and nothing is sent", async () => {
    state.password = null;
    const p = otp.requestLogin(CLOUD, USER); p.catch(() => {});
    const id = events.find(e => e[0] === "otp:prompt")[1].id;
    const r = await otp.submit(id, "123456");
    assert.equal(r.closed, true);
    assert.match(r.error, /No saved password/);
    assert.equal(state.authCalls.length, 0);
});

test("authenticateWithOtp: OTP_REQUIRED raises the prompt and returns the coded session", async () => {
    state.authenticate = async (u, n, p, o) => { if (!o) throw err("OTP_REQUIRED", "OTP required for x\nmore"); return { viaCode: true }; };
    const p = otp.authenticateWithOtp(CLOUD, USER, "pw-secret");
    await new Promise(r => setImmediate(r));
    const prompt = events.find(e => e[0] === "otp:prompt")[1];
    assert.equal(prompt.reason, "OTP required for x");
    await otp.submit(prompt.id, "123456");
    assert.equal((await p).viaCode, true);
});

test("authenticateWithOtp: other errors pass through without prompting", async () => {
    state.authenticate = async () => { throw new Error("network down"); };
    await assert.rejects(() => otp.authenticateWithOtp(CLOUD, USER, "pw"), /network down/);
    assert.equal(events.length, 0);
});

test("ensureSession: no prompt for a non-OTP account or a live session", async () => {
    state.otpState = () => ({ otp: false, live: false });
    assert.deepEqual(await otp.ensureSession(CLOUD, USER), { prompted: false });
    state.otpState = () => ({ otp: true, live: true });
    assert.deepEqual(await otp.ensureSession(CLOUD, USER), { prompted: false });
    assert.equal(events.length, 0);
});

test("ensureSession: flagged account with no live session prompts before the agent starts", async () => {
    const p = otp.ensureSession(CLOUD, USER, "needed before the agent starts");
    await new Promise(r => setImmediate(r));
    const prompt = events.find(e => e[0] === "otp:prompt")[1];
    await otp.submit(prompt.id, "123456");
    assert.deepEqual(await p, { prompted: true });
});

test("keepalive pings live OTP sessions, skips non-OTP accounts, and prompts for an expired one", async () => {
    const states = { "https://a|u1": { otp: true, live: true }, "https://b|u2": { otp: false, live: false }, "https://c|u3": { otp: true, live: true } };
    state.otpState = (url, user) => states[url + "|" + user];
    state.authenticate = async (url) => { if (url === "https://c") throw err("OTP_REQUIRED", "expired"); return {}; };
    await otp.keepaliveOnce([
        { cloudUrl: "https://a", username: "u1" }, { cloudUrl: "https://a", username: "u1" },   // duplicate collapses
        { cloudUrl: "https://b", username: "u2" }, { cloudUrl: "https://c", username: "u3" }
    ]);
    assert.deepEqual(state.authCalls.map(c => c.url), ["https://a", "https://c"], "one ping per OTP account, none for the non-OTP one");
    const prompts = events.filter(e => e[0] === "otp:prompt");
    assert.equal(prompts.length, 1);
    assert.equal(prompts[0][1].cloudUrl, "https://c");
    // leave nothing pending for later tests
    otp.cancel(prompts[0][1].id);
});

test("keepalive ignores transient errors (offline) without prompting", async () => {
    state.authenticate = async () => { throw new Error("ECONNRESET"); };
    await otp.keepaliveOnce([{ cloudUrl: CLOUD, username: USER }]);
    assert.equal(events.length, 0);
});
