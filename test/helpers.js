"use strict";
// Shared test helper: create a temp workspace dir and write fixture files into it.
// `files` maps relative paths to contents; parent dirs are created as needed.
// Callers own cleanup (fs.rmSync(dir, { recursive: true, force: true })), matching
// the existing inline pattern in these tests.
const fs = require("fs");
const os = require("os");
const path = require("path");

function tmpWorkspace(files = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "palsync-test-"));
    for (const rel of Object.keys(files)) {
        const abs = path.join(dir, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, files[rel]);
    }
    return dir;
}

function parseEnvelope(text) {
    const lines = String(text).split("\n");
    const trailer = lines.pop();
    if (!/^Full result: .+$/.test(trailer || "")) throw new Error("Missing final Full result trailer");
    return { envelope: JSON.parse(lines.join("\n")), trailer };
}

// A keychain with nothing saved, and no palsync login password: createServer then never reads the
// real OS keychain, so a machine where `palsync audithelm login` ran still sees no audithelm_* tools.
function emptyKeychain() {
    return {
        setCredential() { throw new Error("test keychain is read-only"); },
        getPassword() { return null; },
        deleteCredential() {}
    };
}

function noAudithelmOptions() {
    return { keychain: emptyKeychain(), resolvePassword: () => ({ password: null, source: null }) };
}

// createServer isolated from the real keychain and from AUDITHELM_* env vars. Use it in every test
// that builds the MCP server and does not test AuditHelm itself.
function createTestServer(getCtx, workspaceDir, options = {}) {
    const { createServer } = require("../src/mcp/server");
    const env = Object.assign({}, process.env);
    for (const key of Object.keys(env)) if (key.startsWith("AUDITHELM_")) delete env[key];
    return createServer(getCtx, workspaceDir, Object.assign({ env, audithelmOptions: noAudithelmOptions() }, options));
}

module.exports = { tmpWorkspace, parseEnvelope, emptyKeychain, noAudithelmOptions, createTestServer };
