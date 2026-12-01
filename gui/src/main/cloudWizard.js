"use strict";
// Backing logic for the "Create new pal" wizard: cloud -> login -> profile -> groups -> details.
// Reuses palsync's own session/API/orchestration code rather than reimplementing any of it —
// see gui/BUILD.md's sibling design notes / the plan this was built from for the full trace.
const { authenticate, setOtpAccount } = require("palsync/src/core/session");
const { resolvePassword } = require("palsync/src/auth/credentialStore");
const keychain = require("palsync/src/platform/keychain");
const testAccounts = require("palsync/src/platform/testAccounts");
const config = require("palsync/src/platform/config");
const { getClouds } = require("palsync/src/auth/credentials");
const { CloudPistonAPIManager } = require("palsync/lib/apiManager");
const { createNewPal } = require("palsync/src/core/createPal");
const templates = require("palsync/src/core/templates");
const palsyncfile = require("palsync/src/core/palsyncfile");
const { push } = require("palsync/src/core/push");
const workspace = require("palsync/src/launcher/workspace");
const palFolder = require("./palFolder");
const { ensureElectronRunAsNode, ensureElectronRunAsNodeForHooks } = require("./agentLaunch");
const fs = require("fs");
const path = require("path");

// Maps workspace.setup()'s `agent` key to the MCP config file it wrote, for the same
// electron.exe-as-node patch ensureMcpRegistered() applies to the existing-folder flow.
const AGENT_KEY_TO_CONFIG_FILE = { claude: ".mcp.json", opencode: "opencode.json" };

// Held for the lifetime of one wizard run. Only one workspace/wizard is ever active at a time
// in this app, so a single module-level session is sufficient (not a per-request map).
let currentSession = null;
let currentCloudUrl = null;

// Display-name overrides, keyed by URL, stored entirely GUI-side (not in palsync's own
// customClouds list) so renaming works uniformly for both custom clouds AND the two hardcoded
// defaults (Cloudpiston, Nimblewire) — those aren't in any list this app can edit directly.
function getNameOverrides() {
    return config.get("cloudNameOverrides", {});
}

// A cloud ENTRY is a name + URL, optionally bound to a username — so one URL can appear several times,
// once per account (e.g. "Test VM 1" for your own login and "Test VM 1 (claude)" for another). Entries
// are told apart by key: the URL alone, or "<url>|<username>" for a user-bound entry. Credentials and
// OTP sessions are already keyed by (url, username) underneath, so entries on one URL never collide.
const entryKey = (c) => (c.username ? c.url + "|" + c.username : c.url);

function accountFlagged(url, username) {
    try { return !!keychain.getOtpRecord(url, username).otp; } catch (e) { return false; }
}

function listClouds() {
    const overrides = getNameOverrides();
    return getClouds().map(c => {
        const key = entryKey(c);
        const entry = Object.assign({}, c, { key, name: overrides[key] || c.name });
        // OTP is per ACCOUNT: only a user-bound entry has a flag to show.
        entry.otp = c.username ? accountFlagged(c.url, c.username) : false;
        return entry;
    });
}

function renameCloud(key, name) {
    if (!name || !name.trim()) return;
    const overrides = getNameOverrides();
    overrides[key] = name.trim();
    config.set("cloudNameOverrides", overrides);
}

// Mirrors credentials.js's private addCustomCloud() — that function isn't exported, so this
// re-implements its small persistence logic directly over the same "customClouds" config key
// rather than widening palsync's own exports for one helper.
// username (optional) binds the entry to an account. opts.implicit: called as a side effect of a
// successful login — skip when ANY entry already exists for the URL (don't add a plain duplicate next
// to a user-bound entry); an explicit add (Manage clouds) only dedupes on url + username.
function addCloud(url, displayName, username, opts) {
    if (!url || typeof url !== "string") return;
    url = url.trim();
    if (!url) return;
    let normalizedUrl = url;
    if (!/^https?:\/\//i.test(url)) normalizedUrl = "https://" + url;
    try {
        const parsed = new URL(normalizedUrl);
        const user = (username || "").trim();
        const known = getClouds();
        const implicit = !!(opts && opts.implicit);
        if (known.some(c => c.url === normalizedUrl && (implicit || (c.username || "") === user))) return;
        const base = (displayName && displayName.trim()) || parsed.hostname || url;
        const name = !(displayName && displayName.trim()) && user ? base + " (" + user + ")" : base;
        const custom = config.get("customClouds", []);
        custom.push(user ? { name, url: normalizedUrl, username: user } : { name, url: normalizedUrl });
        config.set("customClouds", custom);
    } catch (e) {
        // ignore invalid URL
    }
}

function knownAccountsForCloud(cloudUrl) {
    try { return keychain.listUsernames(cloudUrl); }
    catch (e) { return []; }
}

// Only custom (user-added) clouds — the two hardcoded defaults (Cloudpiston/Nimblewire) aren't
// deletable, so this is exactly the deletable list for a "manage clouds" screen.
function listCustomClouds() {
    return config.get("customClouds", []);
}

// Deletes every cached credential under the cloud, and removes it from the custom-clouds list
// Test accounts (extra logins "test login with Bob" can use) live apart from the developer's own
// credentials — see palsync/src/platform/testAccounts. The renderer only ever gets alias + username.
function safeAliases(url) { try { return testAccounts.listAliases(url); } catch (e) { return []; } }
function listTestAccounts(url) { return testAccounts.listAccounts(url); }
function saveTestAccount(url, alias, username, password) { testAccounts.setTestAccount(url, alias, username, password); }
function deleteTestAccount(url, alias) { return testAccounts.deleteTestAccount(url, alias); }

// if it's a custom entry. Hardcoded default clouds (Cloudpiston, Nimblewire) have no list entry
// to remove — deleting one just clears its cached credentials, so the next login there prompts
// fresh again; the cloud itself still shows up (it's hardcoded), same as it always has.
// key: an entry key (see entryKey). A user-bound entry removes only THAT account's saved login; a plain
// entry clears the URL's saved logins except accounts another entry on the same URL is bound to. Test
// accounts (keyed by URL) go only when the last entry on the URL is removed.
function deleteCloud(key) {
    const all = listClouds();
    const entry = all.find(c => c.key === key);
    const url = entry ? entry.url : key;
    const username = entry ? entry.username : undefined;
    const forget = (u) => {
        try { keychain.deleteCredential(url, u); } catch (e) { /* best-effort */ }
        try { keychain.deleteOtpRecord(url, u); } catch (e) { /* best-effort */ }
    };
    if (username) forget(username);
    else {
        const claimed = new Set(all.filter(c => c.url === url && c.username).map(c => c.username));
        for (const u of knownAccountsForCloud(url)) { if (!claimed.has(u)) forget(u); }
    }
    const remaining = all.filter(c => c.key !== key && c.url === url);
    if (!remaining.length) {
        for (const alias of safeAliases(url)) { try { testAccounts.deleteTestAccount(url, alias); } catch (e) { /* best-effort */ } }
    }
    const custom = listCustomClouds().filter(c => !(c.url === url && (c.username || "") === (username || "")));
    config.set("customClouds", custom);
    const overrides = getNameOverrides();
    if (overrides[key]) { delete overrides[key]; config.set("cloudNameOverrides", overrides); }
}

// If exactly one cached account exists for this cloud and its password resolves (keychain or
// env), log in silently with it so the wizard can skip the password form entirely. Returns
// null (not an error) if there's nothing to auto-login with, or if the cached credential no
// longer works — caller falls back to the normal username/password form either way.
async function tryAutoLogin(cloudUrl, entryUsername) {
    // A user-bound entry names its account; a plain entry falls back to "the one saved account".
    const usernames = entryUsername ? [entryUsername] : knownAccountsForCloud(cloudUrl);
    if (usernames.length !== 1) return null;
    const username = usernames[0];
    const { password } = resolvePassword(cloudUrl, username);
    if (!password) return null;
    try {
        return await doAuthenticate(cloudUrl, username, password);
    } catch (e) {
        // OTP account with no live session: tell the wizard to show a code step (the password is
        // already cached) instead of dropping to the full username/password form.
        if (e && e.code === "OTP_REQUIRED") return { needsOtp: true, username };
        return null;
    }
}

// opts.otp: the human says THIS ACCOUNT requires a one-time code (flags the account, so nothing ever
// tries a code-less password login — that counts toward lockout). opts.otpCode: the code.
// Throws OTP_REQUIRED (no network call) when the account is flagged and has neither a live session nor a code.
async function doAuthenticate(cloudUrl, username, password, cloudName, opts) {
    const { otp, otpCode } = opts || {};
    if (otp) setOtpAccount(cloudUrl, username, true);
    const session = await authenticate(cloudUrl, username, password, otpCode ? { otpCode } : undefined);
    keychain.setCredential(cloudUrl, username, password);
    addCloud(cloudUrl, cloudName, undefined, { implicit: true });
    currentSession = session;
    currentCloudUrl = cloudUrl;
    return { username, cloudUrl };
}

// Manage clouds' "Requires OTP" checkbox.
// Every account on a URL with its OTP flag (for the URL's detail view in Manage clouds): accounts with
// a saved login, plus accounts added there that haven't logged in yet.
function listAccountOtp(cloudUrl) {
    const names = new Set(knownAccountsForCloud(cloudUrl));
    for (const c of getClouds()) { if (c.url === cloudUrl && c.username) names.add(c.username); }
    return Array.from(names).sort((a, b) => a.localeCompare(b))
        .map(username => ({ username, otp: accountFlagged(cloudUrl, username) }));
}

// "Add account" on a cloud's detail view: just a username and whether it needs a one-time code. Creates
// the user-bound entry (so the account is listed and a wizard login prefills it) and sets its OTP flag.
// The password is asked for at that account's first login.
function addAccount(cloudUrl, displayName, username, otp) {
    const user = String(username || "").trim();
    if (!user) throw new Error("Enter a username.");
    addCloud(cloudUrl, displayName, user);
    if (otp) setOtpAccount(cloudUrl, user, true);
}

// OTP is per account (one URL can have an OTP account and a plain one), so it can only be set on an
// entry bound to a username.
function setCloudOtp(cloudUrl, username, on) {
    if (!username) throw new Error("OTP is set per account — add an entry with a username for this URL.");
    setOtpAccount(cloudUrl, username, !!on);
}

// Code-only login for an account whose password is already cached (the wizard's "otp" step).
async function otpLogin(cloudUrl, username, otpCode) {
    const { password } = resolvePassword(cloudUrl, username);
    if (!password) throw new Error("No saved password for " + username + " @ " + cloudUrl + ".");
    return doAuthenticate(cloudUrl, username, password, undefined, { otp: true, otpCode });
}

function requireSession() {
    if (!currentSession) throw new Error("Not logged in — authenticate before listing profiles/groups.");
    return currentSession;
}

async function listProfiles() {
    const session = requireSession();
    const resp = await CloudPistonAPIManager.getProfileList(session);
    if (!resp || !resp.success) throw new Error("Could not load profiles (getProfileList failed).");
    return (resp.profileList && resp.profileList["com.contractpal.pal.ProfileInfo"]) || [];
}

async function listGroups(profileId) {
    const session = requireSession();
    const resp = await CloudPistonAPIManager.getGroupList(session, profileId);
    if (!resp || !resp.success) throw new Error("Could not load groups (getGroupList failed).");
    return (resp.groupList && resp.groupList["com.contractpal.pal.GroupInfo"]) || [];
}

async function createPal({ profileId, groupIds, name, description, category, templateId }) {
    const session = requireSession();
    return createNewPal(session, { profileId, groupIds, name, description, category, templateId });
}

// Pal-store templates for the "Create from Template" dialog. The list rows carry no preview image
// (icons come only from getTemplate), so listing stays cheap.
async function searchTemplates(search) {
    const result = await templates.searchTemplates(requireSession(), { search });
    if (!result.ok) throw new Error(result.error);
    return result.templates;
}

async function getTemplate(token) {
    const result = await templates.getTemplate(requireSession(), token);
    if (!result.ok) throw new Error(result.error);
    return result.template;
}

// PalInfoEx's own field names (name, guid, description, branchName, lastModifiedDate) —
// unlike Profile/GroupInfo there's no gotcha here, but normalize the same way selection.js's
// (unexported) normalizePal does, for consistency if that ever needs comparing side by side.
async function listPals(profileId, groupId) {
    const session = requireSession();
    // includeTest/includeInstalled default to false server-side, silently filtering out most
    // real-world pals — src/core/resolve.js always passes both true; match that.
    const resp = await CloudPistonAPIManager.getPalList(session, profileId, groupId, { includeTest: true, includeInstalled: true });
    if (!resp || !resp.success) throw new Error("Could not load pals (getPalList failed).");
    return (resp.palInfoList && resp.palInfoList.PalInfoEx) || [];
}

// baseDir overrides the default `~/PalBuilder` parent — the GUI's own configurable default pal
// folder location setting (File menu), read by the caller from appState and passed through here.
function defaultWorkspaceDir(name, baseDir) {
    return workspace.defaultWorkspaceDir(name, null, baseDir);
}

// Create/open-from-cloud always pull into a brand-new folder, even for a pal already checked
// out elsewhere (the standing rule: every local process/checkout gets its own distinct folder,
// never a shared one, even for the same server-side pal). If the default path is already
// taken, suffix it " (2)", " (3)", ... like a file manager would, until a free one is found.
function resolveAvailableDir(baseDir) {
    if (!fs.existsSync(baseDir)) return baseDir;
    let n = 2;
    while (fs.existsSync(baseDir + " (" + n + ")")) n++;
    return baseDir + " (" + n + ")";
}

// Pull the newly created pal to disk, lock it, inject context, write .palsync.json, and
// register MCP for the given agent — all via palsync's own workspace.setup() orchestration —
// then turn the resulting folder into a workspace tab entry the same way "existing folder" does.
async function materialize({ profile, palGuid, palName, workspaceDir, agentKey, onLog, onStep, forceLock }) {
    const session = requireSession();
    const resolvedAgentKey = agentKey || "claude";
    await workspace.setup({
        session,
        cloudUrl: currentCloudUrl,
        sel: { profile, pal: { guid: palGuid, name: palName } },
        workspaceDir,
        agent: resolvedAgentKey,
        log: onLog || (() => {}),
        onStep: onStep || (() => {}),
        forceLock: !!forceLock
    });
    const configFile = AGENT_KEY_TO_CONFIG_FILE[resolvedAgentKey];
    if (configFile) await ensureElectronRunAsNode(path.join(workspaceDir, configFile), configFile);
    await ensureElectronRunAsNodeForHooks(workspaceDir);
    const validation = await palFolder.validatePalFolder(workspaceDir);
    if (!validation.ok) throw new Error("Pal created, but the local folder didn't validate afterward: " + validation.reason);
    return palFolder.tabFromRecord(workspaceDir, validation.record);
}

// PalBuilder (the desktop app) saves a pal immediately after creating it; so does Chip. Called right
// after materialize() on the create flows only (never on open-from-cloud). Runs the normal push of the
// freshly pulled folder — Chip already holds the lock, and nothing has changed locally, so this is a
// plain server-side save of the pal as created (for a template, that's the copy of the template).
// Never throws: the pal already exists and is usable, so a failed save is reported, not fatal.
async function saveNewPal(workspaceDir) {
    try {
        const session = requireSession();
        const record = await palsyncfile.read(workspaceDir);
        if (!record || !record.palGuid) return { saved: false, reason: "no usable .palsync.json in " + workspaceDir };
        const res = await push(session, record, workspaceDir, {});
        if (!res.pushed) {
            const why = res.refused ? "refused: " + res.refused : "the server did not accept the save";
            return { saved: false, reason: why };
        }
        await palsyncfile.write(workspaceDir, record); // push advanced record.lastModifiedDate
        return { saved: true };
    } catch (e) {
        return { saved: false, reason: e && e.message ? e.message : String(e) };
    }
}

module.exports = {
    listTestAccounts, saveTestAccount, deleteTestAccount,
    listClouds, listCustomClouds, addCloud, deleteCloud, renameCloud, knownAccountsForCloud, authenticate: doAuthenticate, otpLogin, setCloudOtp, listAccountOtp, addAccount, tryAutoLogin,
    listProfiles, listGroups, listPals, createPal, saveNewPal, searchTemplates, getTemplate, defaultWorkspaceDir, resolveAvailableDir, materialize
};
