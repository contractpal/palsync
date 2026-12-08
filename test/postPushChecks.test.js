"use strict";
// pal_push names the runtime checks its change still needs, from the same policy table
// `palsync verify` prints. The paths must be captured BEFORE the save/caller baseline refresh:
// after that the local diff is empty and there is nothing left to classify.
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { tmpWorkspace } = require("./helpers");
const { hashWorkspaceFiles } = require("../src/core/workspaceHash");
const policy = require("../src/core/policy");
const { changePlan } = require("../src/core/verifyPlan");

// push.js destructures refreshResolvedPal at load, so stub it before push.js is first required.
const resolvePath = require.resolve("../src/core/resolve");
const realResolve = require(resolvePath);
require.cache[resolvePath].exports = Object.assign({}, realResolve, {
    refreshResolvedPal: async () => ({ lastModifiedDate: "2026-01-02T00:00:00Z" }),
    resolveServerPalByGuid: async () => ({ lastModifiedDate: "2026-01-02T00:00:00Z" })
});
delete require.cache[require.resolve("../src/core/push")];
const { push } = require("../src/core/push");
const lock = require("../src/core/lock");
const { CloudPistonAPIManager } = require("../lib/apiManager");

const MANIFEST = JSON.stringify({
    pages: { entry: [{ string: "home.html", Page: { filename: "home.html", name: "home" } }] },
    workflows: { entry: [{ string: "console.js", Workflow: { filename: "console.js", workflowType: 12 } }] },
    fragments: { entry: [] }, styles: { entry: [] }, scripts: { entry: [] }, images: { entry: [] },
    emails: { entry: [] }, attachments: { entry: [] }, datasets: { entry: [] }
});
const PAGE = '<html xmlns:c="contractpal"><body><p>hi</p></body></html>';
const WORKFLOW = "function run() { return true; }";

function stubServer() {
    const saved = { acquire: lock.acquireByGuid, save: CloudPistonAPIManager.savePal };
    lock.acquireByGuid = async () => ({ acquired: true, resolved: { id: "ID1", lastModifiedDate: "2026-01-01T00:00:00Z" }, getPalResp: null });
    CloudPistonAPIManager.savePal = async () => ({ success: true });
    return () => { lock.acquireByGuid = saved.acquire; CloudPistonAPIManager.savePal = saved.save; };
}

async function withVerification(level, fn) {
    const previous = process.env.PALSYNC_VERIFICATION;
    process.env.PALSYNC_VERIFICATION = level;
    try { return await fn(); }
    finally {
        if (previous === undefined) delete process.env.PALSYNC_VERIFICATION;
        else process.env.PALSYNC_VERIFICATION = previous;
    }
}

test("push returns the pre-save changed paths and the plan names post-push steps", async () => {
    const dir = tmpWorkspace({ "pal.json": MANIFEST, "pages/home.html": PAGE, "workflows/console.js": WORKFLOW });
    const restore = stubServer();
    try {
        const record = { palGuid: "PAL-1", lastModifiedDate: "2026-01-01T00:00:00Z", fileHashes: hashWorkspaceFiles(dir).files };

        fs.writeFileSync(path.join(dir, "pages", "home.html"), PAGE.replace("hi", "hello"));
        const pagesPush = await push({}, record, dir, {});
        assert.equal(pagesPush.pushed, true);
        assert.deepEqual(pagesPush.changedPaths, ["pages/home.html"]);
        assert.equal(pagesPush.manifestOnly, false);
        await withVerification("standard", () => {
            const { plan } = changePlan(dir, record, pagesPush.changedPaths, { manifestOnly: pagesPush.manifestOnly });
            assert.equal(policy.postPushLine(plan), "Verify next (standard): render desktop");
        });

        // The handler refreshes fileHashes after a push; do the same before the next push so the
        // second diff contains only the workflow edit.
        record.fileHashes = hashWorkspaceFiles(dir).files;
        fs.writeFileSync(path.join(dir, "workflows", "console.js"), WORKFLOW + "\nfunction save() { return true; }");
        const workflowPush = await push({}, record, dir, {});
        assert.equal(workflowPush.pushed, true);
        assert.deepEqual(workflowPush.changedPaths, ["workflows/console.js"]);
        await withVerification("standard", () => {
            const { plan } = changePlan(dir, record, workflowPush.changedPaths, { manifestOnly: workflowPush.manifestOnly });
            assert.equal(policy.postPushLine(plan), "Verify next (standard): behavior");
        });
    } finally {
        restore();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// Load tools.js with push stubbed, as the existing pal_push handler tests do.
function loadToolsWithPush(pushResult) {
    const toolsPath = require.resolve("../src/mcp/tools");
    const pushPath = require.resolve("../src/core/push");
    const saved = new Map([[toolsPath, require.cache[toolsPath]], [pushPath, require.cache[pushPath]]]);
    require.cache[pushPath] = { id: pushPath, filename: pushPath, loaded: true, exports: {
        push: async (session, record) => {
            const result = Object.assign({}, pushResult);
            if (result.pushed && result.newMarker) record.lastModifiedDate = result.newMarker;
            return result;
        }
    } };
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

function pushResult(changedPaths) {
    return {
        pushed: true, newMarker: "M2", serverPaths: [], filesPushed: 1, changedPaths,
        manifestOnly: false, lint: { errors: 0, warnings: 0, findings: [], filesChecked: 1 }, validation: []
    };
}

async function runPush(workspaceDir, changedPaths) {
    const loaded = loadToolsWithPush(pushResult(changedPaths));
    try {
        const tool = loaded.tools.find(candidate => candidate.name === "pal_push");
        const result = await tool.run({
            session: {}, workspaceDir,
            record: { palGuid: "PAL-1", palName: "Demo", lastModifiedDate: "M1", localHash: "digest-1" },
            async persist() {}
        }, {});
        return result;
    } finally {
        loaded.restore();
    }
}

test("pal_push result names the render step for a pages change", async () => {
    const dir = tmpWorkspace({ "pal.json": MANIFEST });
    try {
        const result = await withVerification("standard", () => runPush(dir, ["pages/home.html"]));
        assert.match(result.message, /\n\nVerify next \(standard\): render desktop$/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("pal_push result names the behavior step for a workflow change", async () => {
    const dir = tmpWorkspace({ "pal.json": MANIFEST });
    try {
        const result = await withVerification("standard", () => runPush(dir, ["workflows/console.js"]));
        assert.match(result.message, /\n\nVerify next \(standard\): behavior$/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("pal_push omits the line when the plan has no post-push steps", async () => {
    const dir = tmpWorkspace({ "pal.json": MANIFEST });
    try {
        // Fast mode skips every runtime step; the static checks and push already ran.
        const result = await withVerification("fast", () => runPush(dir, ["pages/home.html"]));
        assert.doesNotMatch(result.message, /Verify next/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
