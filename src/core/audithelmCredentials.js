"use strict";
// Saved AuditHelm login (OS keychain) and the per-workspace client link (.palsync/audithelm.json).
// The keychain entries use the dedicated url "audithelm" (service "palsync:audithelm"), so they
// never collide with a CloudPiston login, which is keyed by the cloud url. Nothing here prints or
// returns a secret in a message; callers get values only from readSaved().
const fs = require("fs");
const path = require("path");

const KEYCHAIN_URL = "audithelm";
// Keychain account name per saved value.
const SAVED_FIELDS = ["apiKey", "user", "pass", "endpoint"];
const LINK_FILE = path.join(".palsync", "audithelm.json");

function defaultKeychain() {
    return require("../platform/keychain");
}

// Returns { values: {apiKey, user, pass, endpoint} (only those saved), error: null | message }.
// Never throws: a keychain with no backend (headless Linux) gives no values and an error message.
function readSaved({ keychain } = {}) {
    const values = {};
    let error = null;
    try {
        const kc = keychain || defaultKeychain();
        for (const field of SAVED_FIELDS) {
            const value = kc.getPassword(KEYCHAIN_URL, field);
            if (value) values[field] = value;
        }
    } catch (e) {
        error = e && e.message ? e.message : String(e);
    }
    return { values, error };
}

// Stores the given values; returns the names that were saved. Throws on a keychain failure.
function save(values, { keychain } = {}) {
    const kc = keychain || defaultKeychain();
    const saved = [];
    for (const field of SAVED_FIELDS) {
        if (values[field]) {
            kc.setCredential(KEYCHAIN_URL, field, values[field]);
            saved.push(field);
        }
    }
    return saved;
}

// Removes every saved value. Throws on a keychain failure.
function clear({ keychain } = {}) {
    const kc = keychain || defaultKeychain();
    for (const field of SAVED_FIELDS) kc.deleteCredential(KEYCHAIN_URL, field);
    return SAVED_FIELDS.slice();
}

function linkPath(workspaceDir) {
    return path.join(workspaceDir, LINK_FILE);
}

// The linked {clientId, host} of a workspace, or null when none (or unreadable).
function readLink(workspaceDir) {
    try {
        const data = JSON.parse(fs.readFileSync(linkPath(workspaceDir), "utf8"));
        if (!data || !/^[1-9][0-9]*$/.test(String(data.clientId))) return null;
        return { clientId: Number(data.clientId), host: data.host || null };
    } catch (e) {
        return null;
    }
}

function writeLink(workspaceDir, { clientId, host }) {
    const file = linkPath(workspaceDir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ clientId: Number(clientId), host: host || null }, null, 2) + "\n", "utf8");
    return file;
}

// The workspace's palsync CloudPiston login identifiers from .palsync.json, or null.
function readPalsyncLogin(workspaceDir) {
    try {
        const data = JSON.parse(fs.readFileSync(path.join(workspaceDir, ".palsync.json"), "utf8"));
        if (!data || !data.cloudUrl || !data.username) return null;
        return { cloudUrl: data.cloudUrl, username: data.username };
    } catch (e) {
        return null;
    }
}

// "https://WWW.Example.com/path" -> "example.com". Ignores scheme, path, port, case, a leading "www.".
function normalizeHost(value) {
    let host = String(value == null ? "" : value).trim().toLowerCase();
    host = host.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
    host = host.split(/[/?#]/)[0].replace(/:\d+$/, "").replace(/\.$/, "");
    return host.replace(/^www\./, "");
}

module.exports = {
    KEYCHAIN_URL, SAVED_FIELDS, LINK_FILE,
    readSaved, save, clear, readLink, writeLink, linkPath, readPalsyncLogin, normalizeHost
};
