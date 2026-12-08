"use strict";
// pal_test and pal_fetch are accepted proof in pal-fix, so a passing run leaves the same durable
// tool-evidence row pal_exercise and pal_screenshot write: bound to the pushed source digest, with
// a short summary. Failures prove nothing and record nothing.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const { tmpWorkspace } = require("./helpers");
const usage = require("../src/core/usage");

const SESSION_ID = "11111111-1111-4111-8111-111111111111";

function loadTools({ testResult, fetchResult }) {
    const toolsPath = require.resolve("../src/mcp/tools");
    const testPath = require.resolve("../src/core/test");
    const previewPath = require.resolve("../src/core/preview");
    const saved = new Map([
        [toolsPath, require.cache[toolsPath]],
        [testPath, require.cache[testPath]],
        [previewPath, require.cache[previewPath]]
    ]);
    require.cache[testPath] = { id: testPath, filename: testPath, loaded: true,
        exports: Object.assign({}, require(testPath), { runTest: async () => Object.assign({}, testResult) }) };
    require.cache[previewPath] = { id: previewPath, filename: previewPath, loaded: true,
        exports: Object.assign({}, require(previewPath), { fetchPagePath: async () => Object.assign({}, fetchResult) }) };
    delete require.cache[toolsPath];
    const loaded = require("../src/mcp/tools");
    return {
        tools: loaded.TOOLS,
        restore() {
            for (const [file, cached] of saved) {
                if (cached) require.cache[file] = cached;
                else delete require.cache[file];
            }
        }
    };
}

function context(workspaceDir) {
    return {
        session: {},
        workspaceDir,
        record: { palGuid: "PAL-1", palName: "Demo", lastModifiedDate: "M1", localHash: "digest-current" },
        requestMeta: { "palsync/sessionId": SESSION_ID }
    };
}

function findTool(tools, name) {
    const found = tools.find(tool => tool.name === name);
    assert.ok(found, "missing tool " + name);
    return found;
}

test("pal_test writes a receipt when the workflow validates, and none when it fails", async () => {
    const ws = tmpWorkspace();
    try {
        let loaded = loadTools({ testResult: { ran: true, kind: "web", workflowName: "orders", success: true, validated: true, validation: [] } });
        try {
            const result = await findTool(loaded.tools, "pal_test").run(context(ws), {});
            assert.equal(result.validated, true);
            assert.equal(result.evidenceRecorded, true);
        } finally { loaded.restore(); }

        let rows = usage.readToolEvidence(ws);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].tool, "pal_test");
        assert.equal(rows[0].palGuid, "PAL-1");
        assert.equal(rows[0].marker, "M1");
        assert.equal(rows[0].sourceDigest, "digest-current");
        assert.equal(rows[0].sessionId, SESSION_ID);
        assert.equal(rows[0].summary, "orders");
        assert.match(rows[0].ts, /^\d{4}-\d\d-\d\dT/);

        loaded = loadTools({ testResult: { ran: true, kind: "web", success: false, validated: false, validation: [] } });
        try {
            const result = await findTool(loaded.tools, "pal_test").run(context(ws), {});
            assert.equal(result.validated, false);
            assert.equal(result.evidenceRecorded, undefined);
        } finally { loaded.restore(); }

        rows = usage.readToolEvidence(ws);
        assert.equal(rows.length, 1, "a failed compile must not add a receipt");
    } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});

test("pal_fetch writes a receipt only when its expect assertions pass", async () => {
    const ws = tmpWorkspace();
    const fetchResult = { fetched: true, url: "https://example.test/index.html", status: 200,
        contentType: "text/html", title: "Home", bytes: 20, html: "<p>Hello</p>" };
    try {
        let loaded = loadTools({ fetchResult });
        try {
            const result = await findTool(loaded.tools, "pal_fetch").run(context(ws), { path: "/index.html", expect: ["Hello"] });
            assert.equal(result.pass, true);
            assert.equal(result.evidenceRecorded, true);
        } finally { loaded.restore(); }

        let rows = usage.readToolEvidence(ws);
        assert.equal(rows.length, 1);
        assert.equal(rows[0].tool, "pal_fetch");
        assert.equal(rows[0].palGuid, "PAL-1");
        assert.equal(rows[0].marker, "M1");
        assert.equal(rows[0].sourceDigest, "digest-current");
        assert.equal(rows[0].sessionId, SESSION_ID);
        assert.equal(rows[0].summary, "/index.html");

        loaded = loadTools({ fetchResult });
        try {
            const result = await findTool(loaded.tools, "pal_fetch").run(context(ws), { path: "/index.html", expect: ["Missing"] });
            assert.equal(result.pass, false);
            assert.equal(result.evidenceRecorded, undefined);
        } finally { loaded.restore(); }

        rows = usage.readToolEvidence(ws);
        assert.equal(rows.length, 1, "failed assertions must not add a receipt");
    } finally { fs.rmSync(ws, { recursive: true, force: true }); }
});
