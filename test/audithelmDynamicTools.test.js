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
    const server = createServer(async () => { throw new Error("context must stay lazy"); }, ws, {
        env: {},
        audithelmOptions: { keychain, resolvePassword: () => ({ password: null, source: null }) }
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
    await client.callTool({ name: "pal_stats", arguments: {} });
    assert.equal((await names()).length, before.length);
    assert.equal(changed, 0);

    // Config appears mid-session; the next tool call registers the tools.
    credentials.save({ apiKey: "ahk_saved", user: "u", pass: "p" }, { keychain });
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
    await client.callTool({ name: "pal_stats", arguments: {} });
    const again = await names();
    assert.deepEqual(again, after);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(changed, changedAfter);

    await client.close();
    fs.rmSync(ws, { recursive: true, force: true });
});
