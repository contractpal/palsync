"use strict";
// Telemetry client. Strictly about palsync + Chip — never pal content.
//
// Auth:
//   - Ping.do (sent with cp-request-telemetry: true) returns session.telemetryAuthToken as
//     "<expiryEpochMs>.<guid>".
//   - The guid is sent on every POST as the "telemetry-auth" header.
//   - When the expiry passes, the next send re-pings (CloudPistonAPIManager.authenticate) first.
//   - A session with no token (cloud can't issue one, or the login never happened) sends nothing.
//
// Events: one POST each, a lean JSON body. "action" discriminates:
//   { "action":  "sessionStart" | "stats" | "sessionEnd",
//     "pal":     { "palId": "<pal guid>", "size": "<tracked bytes>" },
//     "session": { "id": "<random per session>", "source": "chip" | "mcp" } }
// All leaf values are strings. stats adds the caller's own keys alongside these three; the three
// core keys always win. palId + size are the only things said about the pal.
const crypto = require("crypto");
const fs = require("fs");
const { CloudPistonAPIManager } = require("../../lib/apiManager");

const TELEMETRY_URL = "https://cpswebt-13c0.cloudpiston.com/";
// Refresh slightly early so a request never leaves with a token that expires in flight.
const EXPIRY_SKEW_MS = 5000;

// "<expiry>.<guid>" -> { expiresAt (epoch ms), guid }. Split on the FIRST '.' only.
// The expiry is a server-side Java Long: epoch milliseconds.
function parseTelemetryToken(raw) {
    if (typeof raw !== "string") throw new Error("telemetry token missing");
    const dot = raw.indexOf(".");
    if (dot <= 0 || dot === raw.length - 1) throw new Error("telemetry token malformed");
    const expiry = raw.slice(0, dot);
    const guid = raw.slice(dot + 1);
    if (!/^\d+$/.test(expiry)) throw new Error("telemetry token expiry unparseable: " + expiry);
    return { expiresAt: Number(expiry), guid };
}

// Re-pings and updates session.telemetryAuthToken. Needs session.password, which fetchAPI
// clears on a 401 — in that case this throws and the caller must re-authenticate fully.
// Concurrent callers share one in-flight refresh instead of each re-pinging.
const inflightRefresh = new WeakMap();
function refreshTelemetryToken(session) {
    let p = inflightRefresh.get(session);
    if (!p) {
        p = (async () => {
            const ping = await CloudPistonAPIManager.authenticate(session);
            if (!ping || !ping.success) throw new Error("Telemetry token refresh failed (Ping.do)");
            session.telemetryAuthToken = ping.telemetryAuthToken;
            return parseTelemetryToken(session.telemetryAuthToken);
        })().finally(() => inflightRefresh.delete(session));
        inflightRefresh.set(session, p);
    }
    return p;
}

// Returns a non-expired guid, refreshing first if needed.
async function getTelemetryGuid(session, now = Date.now) {
    let token = parseTelemetryToken(session.telemetryAuthToken);
    if (now() + EXPIRY_SKEW_MS >= token.expiresAt) token = await refreshTelemetryToken(session);
    return token.guid;
}

let lastResponse = null;

async function sendTelemetry(session, body, fetchImpl = fetch) {
    const guid = await getTelemetryGuid(session);
    const resp = await fetchImpl(TELEMETRY_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json", "telemetry-auth": guid },
        body: JSON.stringify(body)
    });
    // TEMP diagnostics: what the server actually answered (a 200 can hide a redirect / ignored body).
    let bodyText = "";
    try { if (typeof resp.text === "function") bodyText = (await resp.text()).slice(0, 200); } catch (e) { /* ignore */ }
    lastResponse = { url: resp.url, redirected: !!resp.redirected, status: resp.status, body: bodyText };
    if (!resp.ok) throw new Error("Telemetry POST failed: " + resp.status);
    return resp.status;
}

// TEMP: also logs to <tmpdir>/palsync-telemetry.log, because Chip's main-process console is hard to see.
function debugLog(line) {
    if (process.env.PALSYNC_TELEMETRY_LOG === "off") return; // tests set this so they don't write the real log
    const msg = "[telemetry] " + line;
    console.error(msg);
    try { fs.appendFileSync(require("path").join(require("os").tmpdir(), "palsync-telemetry.log"), new Date().toISOString() + " " + msg + "\n"); } catch (e) { /* ignore */ }
}

// Pal size: the server-tracked files only (the same set pull/push manage — see workspaceHash.js).
// Returns { files, bytes }, or null if the workspace can't be read.
function palSize(workspaceDir) {
    try {
        const files = require("./workspaceHash").listScopedFiles(workspaceDir);
        let bytes = 0;
        for (const f of files) { try { bytes += fs.statSync(f.abs).size; } catch (e) { /* skip */ } }
        return { files: files.length, bytes };
    } catch (e) { return null; }
}

// Recursively turns every leaf into a string; null/undefined are dropped (keys and array items).
function stringify(v) {
    if (v === null || v === undefined) return undefined;
    if (Array.isArray(v)) return v.map(stringify).filter((x) => x !== undefined);
    if (typeof v === "object") {
        const out = {};
        for (const k of Object.keys(v)) { const s = stringify(v[k]); if (s !== undefined) out[k] = s; }
        return out;
    }
    return String(v);
}

// The lean event body. `extra` (stats) rides alongside; the three core keys always win.
function buildBody(action, t, extra) {
    return Object.assign({}, stringify(extra), stringify({
        action,
        pal: { palId: t.palGuid, size: t.palBytes },
        session: { id: t.id, source: t.source }
    }));
}

// Emits one event for a session that has been started with startTelemetrySession. Fire-and-forget
// in spirit: it NEVER rejects and never throws, and resolves false when nothing was sent (no token,
// session not started, or a send error), so telemetry can't break or block a feature.
async function emit(session, action, extra, fetchImpl = fetch) {
    try {
        if (!session || !session.telemetryAuthToken || !session.telemetry) return false;
        const body = buildBody(action, session.telemetry, extra);
        const status = await sendTelemetry(session, body, fetchImpl);
        debugLog(action + " sent, status " + status + " last=" + JSON.stringify(lastResponse));
        return true;
    } catch (e) {
        debugLog(action + " failed: " + (e && e.message));
        return false;
    }
}

// Call once per session, AFTER the pal is known. source: "chip" (Chip's own pal session) or
// "mcp" (the agent's MCP server). A session with no telemetry token is a silent no-op.
function startTelemetrySession(session, { workspaceDir, palGuid, source }, fetchImpl = fetch) {
    // TEMP diagnostics: every start attempt is logged, including why it was skipped.
    if (!session) { debugLog("sessionStart skipped: no session (source=" + source + ")"); return Promise.resolve(false); }
    if (!session.telemetryAuthToken) { debugLog("sessionStart skipped: Ping returned no telemetryAuthToken (source=" + source + ")"); return Promise.resolve(false); }
    if (session.telemetry) { debugLog("sessionStart skipped: session already started (source=" + source + ")"); return Promise.resolve(false); }
    debugLog("sessionStart starting (source=" + source + ", palGuid=" + (palGuid ? "set" : "missing") + ")");
    const size = workspaceDir ? palSize(workspaceDir) : null;
    session.telemetry = { id: crypto.randomUUID(), palGuid: palGuid || null, source: source || null, palBytes: size ? size.bytes : null, ended: false };
    return emit(session, "sessionStart", {}, fetchImpl);
}

// Counters/measurements for the session so far: any JSON object, added alongside action/pal/session
// (e.g. { toolCalls: 3, failures: [{ code: "E1", count: 2 }] }). Callers own keeping it free of pal content.
function sendStats(session, extra, fetchImpl = fetch) {
    return emit(session, "stats", extra, fetchImpl);
}

// Once per session; later calls are no-ops.
function endTelemetrySession(session, fetchImpl = fetch) {
    if (!session || !session.telemetry || session.telemetry.ended) return Promise.resolve(false);
    session.telemetry.ended = true;
    return emit(session, "sessionEnd", {}, fetchImpl);
}

module.exports = {
    startTelemetrySession, sendStats, endTelemetrySession,
    parseTelemetryToken, refreshTelemetryToken, getTelemetryGuid, sendTelemetry, palSize, buildBody, TELEMETRY_URL
};
