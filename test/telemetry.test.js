"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.PALSYNC_TELEMETRY_LOG = "off"; // keep fake events out of the real %TEMP% debug log

const apiPath = require.resolve("../lib/apiManager");
const telPath = require.resolve("../src/core/telemetry");

function load(pingImpl) {
    delete require.cache[telPath];
    const real = require(apiPath).CloudPistonAPIManager;
    const orig = real.authenticate;
    real.authenticate = pingImpl || (async () => ({}));
    const mod = require(telPath);
    return { mod, restore: () => { real.authenticate = orig; } };
}
const future = (g) => (Date.now() + 3600000) + "." + g;
function recorder() {
    const calls = [];
    const fake = async (url, opts) => { calls.push({ url, opts, body: JSON.parse(opts.body) }); return { ok: true, status: 200 }; };
    return { calls, fake };
}

test("parseTelemetryToken splits on the first dot; expiry is epoch ms", () => {
    const { mod, restore } = load();
    try {
        const t = mod.parseTelemetryToken("1893456000000.abc-123");
        assert.strictEqual(t.guid, "abc-123");
        assert.strictEqual(t.expiresAt, 1893456000000);
        assert.throws(() => mod.parseTelemetryToken("soon.abc"));
        assert.throws(() => mod.parseTelemetryToken("nodot"));
        assert.throws(() => mod.parseTelemetryToken(".guid"));
        assert.throws(() => mod.parseTelemetryToken("123."));
        assert.throws(() => mod.parseTelemetryToken(undefined));
    } finally { restore(); }
});

test("palSize counts server-tracked files and bytes only", () => {
    const { mod, restore } = load();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tel-pal-"));
    try {
        fs.mkdirSync(path.join(dir, "pages"));
        fs.writeFileSync(path.join(dir, "pages", "a.xhtml"), "12345");
        fs.writeFileSync(path.join(dir, "pal.json"), "{}");
        fs.writeFileSync(path.join(dir, "spec.md"), "not tracked");
        assert.deepStrictEqual(mod.palSize(dir), { files: 2, bytes: 7 });
    } finally { restore(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// Asserts a value is a string, or an object/array whose every leaf is a string.
function allLeavesStrings(v) {
    if (Array.isArray(v)) return v.every(allLeavesStrings);
    if (v && typeof v === "object") return Object.values(v).every(allLeavesStrings);
    return typeof v === "string";
}

test("sessionStart / stats / sessionEnd: lean body + telemetry-auth header", async () => {
    const { mod, restore } = load();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tel-pal-"));
    try {
        fs.writeFileSync(path.join(dir, "pal.json"), "{}");
        const session = { telemetryAuthToken: future("guid-1") };
        const { calls, fake } = recorder();
        assert.strictEqual(await mod.startTelemetrySession(session, { workspaceDir: dir, palGuid: "PAL-1", source: "mcp" }, fake), true);
        await mod.sendStats(session, { toolCalls: 3, failures: [{ code: "E1", count: 2 }] }, fake);
        await mod.endTelemetrySession(session, fake);
        await mod.endTelemetrySession(session, fake); // second end is a no-op

        assert.strictEqual(calls.length, 3);
        const [start, stats, end] = calls.map((c) => c.body);
        assert.deepStrictEqual(calls.map((c) => c.body.action), ["sessionStart", "stats", "sessionEnd"]);

        // Exactly the agreed shape: action + pal{palId,size} + session{id,source}, nothing else.
        assert.deepStrictEqual(Object.keys(start), ["action", "pal", "session"]);
        assert.deepStrictEqual(start.pal, { palId: "PAL-1", size: "2" });
        assert.deepStrictEqual(Object.keys(start.session).sort(), ["id", "source"]);
        assert.strictEqual(start.session.source, "mcp");
        assert.ok(start.session.id);
        assert.deepStrictEqual(Object.keys(end), ["action", "pal", "session"]);

        // Every event repeats pal + session so each POST stands alone; the session id is stable.
        for (const b of [stats, end]) {
            assert.deepStrictEqual(b.pal, { palId: "PAL-1", size: "2" });
            assert.strictEqual(b.session.id, start.session.id);
        }
        // stats extras ride alongside, coerced to strings.
        assert.strictEqual(stats.toolCalls, "3");
        assert.deepStrictEqual(stats.failures, [{ code: "E1", count: "2" }]);

        for (const c of calls) {
            assert.strictEqual(c.url, mod.TELEMETRY_URL);
            assert.strictEqual(c.opts.headers["telemetry-auth"], "guid-1");
            assert.ok(allLeavesStrings(c.body));
        }
        assert.ok(!/password|username|cloudUrl|sessionAuthToken|telemetryAuthToken/i.test(JSON.stringify(calls.map((c) => c.body))));
    } finally { restore(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("buildBody: leaves become strings, nulls dropped, core keys can't be overridden", () => {
    const { mod, restore } = load();
    try {
        const t = { id: "S", source: "chip", palGuid: "G", palBytes: 5 };
        assert.deepStrictEqual(mod.buildBody("sessionStart", t), { action: "sessionStart", pal: { palId: "G", size: "5" }, session: { id: "S", source: "chip" } });
        // Unknown size: the key is dropped, not sent as "null".
        assert.deepStrictEqual(mod.buildBody("sessionEnd", { id: "S", source: "chip", palGuid: "G", palBytes: null }).pal, { palId: "G" });
        const b = mod.buildBody("stats", t, { n: 5, ok: true, z: null, action: "evil", pal: "evil" });
        assert.deepStrictEqual([b.n, b.ok, "z" in b], ["5", "true", false]);
        assert.strictEqual(b.action, "stats");
        assert.deepStrictEqual(b.pal, { palId: "G", size: "5" });
    } finally { restore(); }
});

test("no telemetry token -> nothing is sent and nothing is thrown", async () => {
    const { mod, restore } = load();
    try {
        const session = { telemetryAuthToken: undefined };
        const { calls, fake } = recorder();
        assert.strictEqual(await mod.startTelemetrySession(session, { palGuid: "P", source: "mcp" }, fake), false);
        assert.strictEqual(await mod.sendStats(session, {}, fake), false);
        assert.strictEqual(await mod.endTelemetrySession(session, fake), false);
        assert.strictEqual(calls.length, 0);
    } finally { restore(); }
});

test("a send failure resolves false instead of throwing", async () => {
    const { mod, restore } = load();
    try {
        const session = { telemetryAuthToken: future("g") };
        const bad = async () => ({ ok: false, status: 500 });
        assert.strictEqual(await mod.startTelemetrySession(session, { palGuid: "P", source: "mcp" }, bad), false);
    } finally { restore(); }
});

test("concurrent sends after expiry share a single re-ping and use the fresh guid", async () => {
    let pings = 0;
    const fresh = future("guid-3");
    const { mod, restore } = load(async () => { pings++; await new Promise((r) => setTimeout(r, 10)); return { success: true, telemetryAuthToken: fresh }; });
    try {
        const session = { telemetryAuthToken: (Date.now() - 1000) + ".old" };
        const headers = [];
        const ok = async (u, o) => { headers.push(o.headers["telemetry-auth"]); return { ok: true, status: 200 }; };
        await Promise.all([1, 2, 3].map(() => mod.sendTelemetry(session, {}, ok)));
        assert.strictEqual(pings, 1);
        assert.deepStrictEqual(headers, ["guid-3", "guid-3", "guid-3"]);
        assert.strictEqual(session.telemetryAuthToken, fresh);
    } finally { restore(); }
});
