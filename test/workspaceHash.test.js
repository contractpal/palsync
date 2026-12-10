"use strict";
// workspaceHash scope: a root-level spec.json is lifecycle state, not server-tracked source, so
// it must never enter any hash — editing it cannot create UNPUSHED_CHANGES drift.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { tmpWorkspace } = require("./helpers");
const { hashWorkspace, hashWorkspaceFiles } = require("../src/core/workspaceHash");

test("root spec.json does not enter any workspace hash", () => {
    const ws = tmpWorkspace({ "pal.json": "{}\n", "spec.json": "{\"version\":1,\"status\":\"draft\"}\n" });
    fs.mkdirSync(path.join(ws, "pages"), { recursive: true });
    fs.writeFileSync(path.join(ws, "pages", "index.html"), "<h1>Hi</h1>");
    const before = hashWorkspace(ws);
    const beforeFiles = hashWorkspaceFiles(ws);
    fs.writeFileSync(path.join(ws, "spec.json"), "{\"version\":1,\"status\":\"approved\"}\n");
    assert.equal(hashWorkspace(ws), before);
    assert.deepStrictEqual(hashWorkspaceFiles(ws), beforeFiles);
    assert.equal(Object.prototype.hasOwnProperty.call(beforeFiles.files, "spec.json"), false);
    fs.rmSync(ws, { recursive: true, force: true });
});
