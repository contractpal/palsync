"use strict";
// Build + authenticate a CloudPiston session, headless. Reuses the unchanged palpush
// apiManager. Credentials are supplied by the caller (env or keychain) — never read from or
// written to disk here.
//
// OTP accounts: the server-side session is per ACCOUNT per server (not per pal/enterprise), so
// the session token lives in the OS keychain keyed by (cloudUrl, username) and is shared by every
// palsync/Chip process. The token is short-lived (60-minute SLIDING TTL on the server, refreshed
// by each request); the server's 402 is authoritative and `lastUsed` is only an early hint.
// The human always supplies the code — see lib/otpError.js for the lockout rules.
const { CloudPistonAPIManager } = require("../../lib/apiManager");
const { OtpRequiredError, OtpFailedError } = require("../../lib/otpError");

// Treat a stored token as probably-expired after this much idle time, and skip the network
// round-trip that would only produce a 402. Conservative vs the server's 60 min.
const STALE_MS = 50 * 60 * 1000;
// Persist `lastUsed` at most this often — the token is shared across processes via the keychain.
const TOUCH_MS = 60 * 1000;

// Keychain access is lazy (the native addon is heavy) and never fatal: a headless box with no
// Secret Service simply has no persisted OTP session, which degrades to "ask for a code".
function store() { return require("../platform/keychain"); }
function readRecord(url, username) {
    try { return store().getOtpRecord(url, username); }
    catch (e) { return { otp: false, token: null, lastUsed: 0 }; }
}
function writeRecord(url, username, rec) {
    try { store().setOtpRecord(url, username, rec); return true; }
    catch (e) { return false; }
}

const isStale = (rec, now) => !rec.lastUsed || now - rec.lastUsed > STALE_MS;

// Is this account declared/learned as needing a one-time code on this cloud?
function isOtpAccount(url, username) { return readRecord(url, username).otp; }

// { otp, live } for UI: is the account OTP-flagged, and is there a stored session that is probably
// still alive (the server's 402 stays authoritative — `live` is only the idle-time hint).
function otpState(url, username, now = Date.now) {
    const rec = readRecord(url, username);
    return { otp: rec.otp, live: !!(rec.token && !isStale(rec, now())) };
}

// Human-declared flag (Chip's "this cloud uses OTP" toggle, `palsync login --otp`). Turning it
// off also drops any stored token.
function setOtpAccount(url, username, on) {
    const rec = readRecord(url, username);
    if (on) return writeRecord(url, username, { ...rec, otp: true });
    try { store().deleteOtpRecord(url, username); } catch (e) { /* best-effort */ }
    return true;
}

// Drop only the token (keeps the otp flag) — logout of the server session.
function clearOtpSession(url, username) {
    const rec = readRecord(url, username);
    if (rec.otp) writeRecord(url, username, { otp: true, token: null, lastUsed: 0 });
}

// Returns a live session ({ username, password, userId, environment:{url}, lockInfo })
// with userId populated from Ping.do, or throws on auth failure.
//   opts.otpCode — a one-time code the human just supplied; logs in with it and stores the
//                  resulting session token. Throws OtpFailedError if rejected.
// Throws OtpRequiredError (no network call made) when the account is OTP-flagged and there is no
// usable stored session and no code.
async function authenticate(url, username, password, opts) {
    const { otpCode, now = Date.now } = opts || {};
    if (!url || !username || !password) {
        throw new Error("authenticate requires url, username and password");
    }
    if (otpCode !== undefined && otpCode !== null && !/^\d{4,10}$/.test(String(otpCode).trim())) {
        // Reject locally — a malformed code must never reach the server as a failed attempt.
        throw new Error("The one-time code must be digits only (e.g. 123456).");
    }
    const session = {
        username,
        password,
        userId: undefined,
        environment: { url },
        lockInfo: undefined,
        sessionAuthToken: undefined,
        telemetryAuthToken: undefined
    };

    const rec = readRecord(url, username);
    const usingCode = otpCode !== undefined && otpCode !== null && String(otpCode).trim() !== "";
    if (usingCode) {
        session.otpCode = String(otpCode).trim();
    } else if (rec.token && !isStale(rec, now())) {
        session.otpToken = rec.token;
    } else if (rec.otp) {
        // This ACCOUNT is flagged (per account, never per cloud — two accounts on one URL can differ):
        // never send its password alone.
        throw new OtpRequiredError(url, username, rec.token ? "session idle too long" : "no active session");
    }
    if (usingCode || rec.otp || session.otpToken) session.otpAccount = true;

    // Hooks the API manager calls. refreshOtpToken: after a 402 (or before a token-less request)
    // look for a token another process stored; if the stored one is the dead one we used, drop it.
    session.refreshOtpToken = (used) => {
        const cur = readRecord(url, username);
        if (cur.token && cur.token !== used && !isStale(cur, now())) return cur.token;
        if (cur.token && cur.token === used) writeRecord(url, username, { otp: true, token: null, lastUsed: 0 });
        return null;
    };
    // 0 so the first successful request (e.g. a keepalive Ping) counts as a use and refreshes lastUsed.
    let lastTouch = 0;
    session.touchOtp = () => {
        const t = now();
        if (t - lastTouch < TOUCH_MS) return;
        lastTouch = t;
        const cur = readRecord(url, username);
        // Only refresh the record if it is still OUR token — never clobber a newer login.
        if (cur.token && cur.token === session.otpToken) writeRecord(url, username, { ...cur, lastUsed: t });
    };

    // A 402 on the stored token surfaces here as OtpRequiredError (no password fallback).
    const ping = await CloudPistonAPIManager.authenticate(session);
    if (!ping || !ping.success) {
        if (usingCode) throw new OtpFailedError(url, username);
        throw new Error("Authentication failed (Ping.do) for " + username + " @ " + url);
    }
    session.userId = ping.userPath;
    session.sessionAuthToken = ping.sessionAuthToken;
    session.telemetryAuthToken = ping.telemetryAuthToken;

    if (usingCode) {
        const token = ping.sessionAuthToken;
        session.otpCode = undefined;
        if (token) {
            // Server issued an OTP session: from now on authenticate with STP~<token>, not the password.
            session.otpToken = token;
            session.otpAccount = true;
            writeRecord(url, username, { otp: true, token, lastUsed: now() });
        } else {
            // The server accepted the login but issued no session token => this account doesn't use
            // OTP here. Keep using the password; don't flag the account.
            session.otpAccount = false;
        }
    }
    return session;
}

module.exports = { authenticate, isOtpAccount, otpState, setOtpAccount, clearOtpSession, STALE_MS, TOUCH_MS };
