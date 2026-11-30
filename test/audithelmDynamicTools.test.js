"use strict";
// AC-6: an MCP server started without AuditHelm config registers the audithelm_* tools once, after
// a later tool call finds config present (here: a key saved to a fake keychain mid-session).
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
const { InMemoryTransport } = require("@modelcontextprotocol/sdk/inMemory.js");
const { ToolListChangedNotificationSchema } = require("@modelcontextprotocol/sdk/types.js");
const { createServer } = require("../src/mcp/server");
const credentials = require("../src/core/audithelmCredentials");
const { tmpWorkspace } = require("./helpers");

function fakeKeychain() {
    const store = new Map();
    return {
        setCredential(url, user, pw) { store.set(url + "|" + user, pw); },
        getPassword(url, user) { return store.has(url + "|" + user) ? store.get(url + "|" + user) : null; },
        deleteCredential(url, user) { store.delete(url + "|" + user); }
    };
}

test("MCP server: audithelm_* tools appear once after a tool call finds config present", async () => {
    const ws = tmpWorkspace();
    const keychain = fakeKeychain();
    let clock = 1000;
    const server = createServer(async () => { throw new Error("context must stay lazy"); }, ws, {
        env: {},
        audithelmOptions: { keychain, resolvePassword: () => ({ password: null, source: null }) },
        now: () => clock
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "audithelm-dynamic-test", version: "1" });
    let changed = 0;
    client.setNotificationHandler(ToolListChangedNotificationSchema, () => { changed++; });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const names = async () => (await client.listTools()).tools.map(t => t.name);

    const before = await names();
    assert.deepEqual(before.filter(n => n.startsWith("audithelm_")), []);

    // Not configured yet: a tool call registers nothing.
    clock += 6000;
    await client.callTool({ name: "pal_stats", arguments: {} });
    assert.equal((await names()).length, before.length);
    assert.equal(changed, 0);

    // Config appears mid-session. Within the 5 s TTL the memoized "not configured" result is used.
    credentials.save({ apiKey: "ahk_saved", user: "u", pass: "p" }, { keychain });
    clock += 1000;
    await client.callTool({ name: "pal_stats", arguments: {} });
    assert.equal((await names()).length, before.length);

    // After the TTL, the next tool call registers the tools.
    clock += 5000;
    await client.callTool({ name: "pal_stats", arguments: {} });
    const after = await names();
    assert.equal(after.length, before.length + 7);
    assert.equal(after.filter(n => n.startsWith("audithelm_")).length, 7);
    assert.equal(new Set(after).size, after.length, "a tool is listed twice");
    assert.deepEqual(after, after.slice().sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), "tools/list stays code-point sorted");
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(changed >= 1, "no tools/list_changed notification");

    // Further calls never register them again.
    const changedAfter = changed;
    await client.callTool({ name: "pal_stats", arguments: {} });
    clock += 60000;
    await client.callTool({ name: "pal_stats", arguments: {} });
    const again = await names();
    assert.deepEqual(again, after);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(changed, changedAfter);

    await client.close();
    fs.rmSync(ws, { recursive: true, force: true });
});

async function connectWithClock(keychain, clock) {
    const ws = tmpWorkspace();
    const server = createServer(async () => { throw new Error("context must stay lazy"); }, ws, {
        env: {},
        audithelmOptions: { keychain, resolvePassword: () => ({ password: null, source: null }) },
        now: () => clock.t
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "audithelm-dynamic-test", version: "1" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    return { ws, server, client };
}

test("MCP server: an unconfigured server reads the keychain at most once per 5 s", async () => {
    const keychain = fakeKeychain();
    let reads = 0;
    const getPassword = keychain.getPassword;
    keychain.getPassword = (url, user) => { reads++; return getPassword(url, user); };
    const clock = { t: 1000 };
    const { ws, client } = await connectWithClock(keychain, clock);
    const startupReads = reads;
    assert.ok(startupReads > 0, "the startup check reads the keychain");

    for (let i = 0; i < 5; i++) {
        clock.t += 500;
        await client.callTool({ name: "pal_stats", arguments: {} });
    }
    assert.equal(reads, startupReads, "a call within the TTL read the keychain again");

    clock.t += 3000;
    await client.callTool({ name: "pal_stats", arguments: {} });
    assert.equal(reads, startupReads * 2, "the check after the TTL did not read the keychain");

    await client.close();
    fs.rmSync(ws, { recursive: true, force: true });
});

test("MCP server: a failed registration part way is retried with no duplicate tools", async () => {
    const keychain = fakeKeychain();
    const clock = { t: 1000 };
    const { ws, server, client } = await connectWithClock(keychain, clock);
    const names = async () => (await client.listTools()).tools.map(t => t.name);
    const before = await names();

    // The 3rd audithelm_* registration fails once.
    const registerTool = server.registerTool.bind(server);
    let audithelmCalls = 0;
    server.registerTool = (name, ...rest) => {
        if (name.startsWith("audithelm_") && ++audithelmCalls === 3) throw new Error("injected failure");
        return registerTool(name, ...rest);
    };

    credentials.save({ apiKey: "ahk_saved", user: "u", pass: "p" }, { keychain });
    clock.t += 6000;
    await client.callTool({ name: "pal_stats", arguments: {} });
    const partial = await names();
    assert.equal(partial.length, before.length + 2, "the 2 tools that registered stay listed");

    // After the TTL, the retry registers the remaining 5 tools.
    clock.t += 6000;
    await client.callTool({ name: "pal_stats", arguments: {} });
    const after = await names();
    assert.equal(after.length, before.length + 7);
    assert.equal(after.filter(n => n.startsWith("audithelm_")).length, 7);
    assert.equal(new Set(after).size, after.length, "a tool is listed twice");

    // Registered now: no more attempts.
    const callsAfter = audithelmCalls;
    clock.t += 6000;
    await client.callTool({ name: "pal_stats", arguments: {} });
    assert.equal(audithelmCalls, callsAfter);
    assert.deepEqual(await names(), after);

    await client.close();
    fs.rmSync(ws, { recursive: true, force: true });
});
