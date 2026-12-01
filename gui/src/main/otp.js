"use strict";
// Chip's one-time-code (OTP) broker. The OTP session is per (cloud, account) and lives in the OS
// keychain (palsync/src/core/session.js), shared by every pal tab, every agent's MCP process and
// the plain CLI. This module is the human-facing half:
//
//   - requestLogin(): ask the human for a code through ONE global prompt (the renderer's
//     OtpPromptModal), dedupe concurrent askers for the same account, log in with it, and resolve
//     every waiter with the new session. Two rejected codes close the prompt (each wrong code
//     counts toward server lockout) — the human can reopen it deliberately.
//   - authenticateWithOtp(): palsync's authenticate() that falls back to that prompt on OTP_REQUIRED.
//   - ensureForFolder(): called before an agent console starts, so the agent never begins a task on a
//     dead session (it could only fail with "OTP required" — it has no way to type a code).
//   - keepalive: while agent consoles are running, ping each of their OTP sessions so the server's
//     sliding idle TTL doesn't expire mid-task; if one already expired (sleep, long idle), prompt.
//
// The code is never stored: it goes straight into authenticate(), and only the resulting
// session token is kept (by palsync, in the keychain).
const { authenticate, otpState, setOtpAccount } = require("palsync/src/core/session");
const { resolvePassword } = require("palsync/src/auth/credentialStore");

const MAX_CODE_ATTEMPTS = 2;
const KEEPALIVE_MS = 10 * 60 * 1000;

let sendToRenderer = () => {};
let bringToFront = () => {};
// key -> { id, cloudUrl, username, reason, attempts, waiters: [{resolve, reject}] }
const pending = new Map();
let seq = 0;
let keepaliveTimer = null;

const keyOf = (cloudUrl, username) => cloudUrl + "|" + username;

function init({ send, focus }) {
    if (typeof send === "function") sendToRenderer = send;
    if (typeof focus === "function") bringToFront = focus;
}

function cancelledError(cloudUrl, username) {
    const e = new Error("One-time code entry was cancelled for " + username + " @ " + cloudUrl + ".");
    e.code = "OTP_CANCELLED";
    return e;
}

function finish(entry, fn) {
    pending.delete(keyOf(entry.cloudUrl, entry.username));
    sendToRenderer("otp:close", { id: entry.id });
    for (const w of entry.waiters) fn(w);
}

// Ask the human for a code and log in with it. Resolves with the new session.
function requestLogin(cloudUrl, username, reason) {
    return new Promise((resolve, reject) => {
        const k = keyOf(cloudUrl, username);
        let entry = pending.get(k);
        if (entry) { entry.waiters.push({ resolve, reject }); return; }   // already asking — share the answer
        entry = { id: "otp-" + (++seq), cloudUrl, username, reason: reason || null, attempts: 0, waiters: [{ resolve, reject }] };
        pending.set(k, entry);
        sendToRenderer("otp:prompt", { id: entry.id, cloudUrl, username, reason: entry.reason });
        bringToFront();
    });
}

// Renderer submitted a code. Returns { ok:true } | { ok:false, error, closed? }.
async function submit(id, code) {
    const entry = Array.from(pending.values()).find(e => e.id === id);
    if (!entry) return { ok: false, error: "That prompt is no longer open.", closed: true };
    const { password } = resolvePassword(entry.cloudUrl, entry.username);
    if (!password) {
        const err = new Error("No saved password for " + entry.username + " @ " + entry.cloudUrl + " — log in once from the cloud wizard first.");
        finish(entry, w => w.reject(err));
        return { ok: false, error: err.message, closed: true };
    }
    try {
        const session = await authenticate(entry.cloudUrl, entry.username, password, { otpCode: String(code || "").trim() });
        finish(entry, w => w.resolve(session));
        return { ok: true };
    } catch (e) {
        if (e && e.code === "OTP_FAILED") {
            entry.attempts++;
            if (entry.attempts >= MAX_CODE_ATTEMPTS) {
                finish(entry, w => w.reject(e));
                return { ok: false, closed: true,
                    error: e.message + " Stopped after " + MAX_CODE_ATTEMPTS + " tries so the account isn't locked out — wait for a fresh code and try again." };
            }
            return { ok: false, error: e.message + " Wait for the next code, then try once more." };
        }
        // Malformed code (rejected locally, never sent) or a transport error: not counted as an attempt.
        return { ok: false, error: e && e.message ? e.message : String(e) };
    }
}

// Direct code login for the terminal prompt (ConsoleTab asks "OTP Code Required:" before the agent
// starts and calls this). The renderer owns the 2-try limit. { ok } | { ok:false, error, rejected }.
async function loginWithCode(cloudUrl, username, code) {
    const { password } = resolvePassword(cloudUrl, username);
    if (!password) return { ok: false, error: "No saved password for " + username + " @ " + cloudUrl + " — log in once from the cloud wizard first." };
    try {
        await authenticate(cloudUrl, username, password, { otpCode: String(code || "").trim() });
        return { ok: true };
    } catch (e) {
        return { ok: false, rejected: !!(e && e.code === "OTP_FAILED"), error: e && e.message ? e.message : String(e) };
    }
}

function cancel(id) {
    const entry = Array.from(pending.values()).find(e => e.id === id);
    if (entry) finish(entry, w => w.reject(cancelledError(entry.cloudUrl, entry.username)));
    return { ok: true };
}

// authenticate() that asks the human for a code when the account needs one and has no live session.
async function authenticateWithOtp(cloudUrl, username, password) {
    try {
        return await authenticate(cloudUrl, username, password);
    } catch (e) {
        if (e && e.code === "OTP_REQUIRED") return requestLogin(cloudUrl, username, e.message.split("\n")[0]);
        throw e;
    }
}

// Make sure an OTP account has a live session (prompting if not). No-op for non-OTP accounts.
async function ensureSession(cloudUrl, username, reason) {
    const st = otpState(cloudUrl, username);
    if (!st.otp || st.live) return { prompted: false };
    await requestLogin(cloudUrl, username, reason || "needed before the agent starts");
    return { prompted: true };
}

// accounts: [{cloudUrl, username}] — ping each live OTP session (resets the server's idle clock);
// an expired one prompts the human instead.
async function keepaliveOnce(accounts) {
    const seen = new Set();
    for (const a of accounts) {
        const k = keyOf(a.cloudUrl, a.username);
        if (seen.has(k)) continue;
        seen.add(k);
        const st = otpState(a.cloudUrl, a.username);
        if (!st.otp) continue;
        const { password } = resolvePassword(a.cloudUrl, a.username);
        if (!password) continue;
        try {
            await authenticate(a.cloudUrl, a.username, password);      // Ping with the stored token
        } catch (e) {
            if (e && e.code === "OTP_REQUIRED") {
                requestLogin(a.cloudUrl, a.username, "your session expired while an agent was running").catch(() => { /* cancelled */ });
            }
            // anything else (offline, server restarting): try again next tick
        }
    }
}

// getAccounts() -> [{cloudUrl, username}] for pal tabs whose agent console is running RIGHT NOW.
// Idle Chip (no agent running) deliberately never keeps a session alive.
function startKeepalive(getAccounts, intervalMs = KEEPALIVE_MS) {
    stopKeepalive();
    keepaliveTimer = setInterval(() => {
        Promise.resolve().then(() => getAccounts()).then(keepaliveOnce).catch(() => { /* best-effort */ });
    }, intervalMs);
    if (keepaliveTimer.unref) keepaliveTimer.unref();
}
function stopKeepalive() { if (keepaliveTimer) { clearInterval(keepaliveTimer); keepaliveTimer = null; } }

module.exports = {
    init, requestLogin, submit, cancel, loginWithCode, authenticateWithOtp, ensureSession,
    keepaliveOnce, startKeepalive, stopKeepalive,
    otpState, setOtpAccount, MAX_CODE_ATTEMPTS
};
