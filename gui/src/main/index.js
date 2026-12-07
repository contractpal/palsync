"use strict";
const { app, BrowserWindow, ipcMain, dialog, shell, Menu } = require("electron");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

// Single-instance lock — found missing 2026-09-11 after a real bug where a mis-patched Windows
// Stop hook launched Chip's own .exe as an unintended second GUI instance (see
// agentLaunch.js's ensureElectronRunAsNodeForHooks for the actual hook fix). That bug is fixed
// at the source, but there was NO guard here against a second instance ever starting for any
// reason — a double-click, a stray relaunch, anything. This must run before any other app setup
// (window creation, ipcMain handlers) so a second launch exits immediately instead of doing any
// of that work. `app.exit(0)` (not `app.quit()`) because `app.quit()` only schedules an async
// quit — the rest of this file would keep executing synchronously in the meantime.
if (!app.requestSingleInstanceLock()) {
    app.exit(0);
}

// Linux's Chromium sandbox FATAL-crash fix (AppImage's chrome-sandbox can never be root-owned)
// does NOT live here - confirmed live 2026-09-15 that the crash happens in Electron's native
// bootstrap BEFORE this script's own JS ever runs at all (proved with a debug print that never
// printed), so no JS-level fix (app.commandLine.appendSwitch, process.env, even a self-relaunch)
// can work. The actual fix bakes ELECTRON_DISABLE_SANDBOX=1 into the AppImage's own AppRun
// launcher script as a post-build step - see gui/scripts/patchLinuxAppRun.js and build-linux.yml.

// Must run before any module below does PATH-dependent work (agent detection, dependency
// checks) - see fixPath.js for why a Finder/Dock-launched app needs this at all.
require("./fixPath").fixPathSync();

const workspaceStore = require("./workspaceStore");
const palFolder = require("./palFolder");
const agentLaunch = require("./agentLaunch");
const ptyManager = require("./ptyManager");
const cloudWizard = require("./cloudWizard");
const versionCheck = require("./versionCheck");
const dependencyCheck = require("./dependencyCheck");
const appState = require("./appState");
const palsyncSettings = require("./palsyncSettings");
const validationSwitch = require("palsync/src/core/validationSwitch");
const browserConfig = require("./browserConfig");
const browserLaunch = require("./browserLaunch");
const testWorkflow = require("./testWorkflow");
const qrCode = require("./qrCode");
const tunnelWorkflow = require("./tunnelWorkflow");
const debugWorkflow = require("./debugWorkflow");
const palStatsWorkflow = require("./palStatsWorkflow");
const imagesPanel = require("./imagesPanel");
const clipboardPanel = require("./clipboardPanel");
const workflowList = require("./workflowList");
const palSession = require("./palSession");
const palsyncSync = require("./palsyncSync");
const webServicesWorkflow = require("./webServicesWorkflow");

const otp = require("./otp");
const palsyncfile = require("palsync/src/core/palsyncfile");

const isDev = !app.isPackaged;
let mainWindow = null;
// One-time-code prompts surface in the main window from anywhere in the main process.
otp.init({
    send: (channel, payload) => { if (mainWindow) mainWindow.webContents.send(channel, payload); },
    focus: () => {
        if (!mainWindow) return;
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
    }
});
// palId -> working dir of each agent console started this run (filtered by ptyManager.isRunning
// when read), so the OTP keepalive knows which cloud/account sessions agents are relying on.
const consoleCwds = new Map();
async function runningOtpAccounts() {
    const out = [];
    for (const [palId, cwd] of consoleCwds) {
        if (!ptyManager.isRunning(palId)) continue;
        try {
            const rec = await palsyncfile.read(cwd);
            if (rec && rec.cloudUrl && rec.username) out.push({ cloudUrl: rec.cloudUrl, username: rec.username });
        } catch (e) { /* unreadable record: skip */ }
    }
    return out;
}
let currentWorkspacePath = null;
let currentWorkspace = null;

function userDataDir() {
    return app.getPath("userData");
}

// This pal tab's persistent identity ("this agent+pal window"), sent as the Chip-Session-ID
// header on every request Chip makes for it — directly (testWorkflow/tunnel/debug/workflowList
// below) and via the agent's own MCP child process (agentLaunch.ensureMcpRegistered). Lazily
// assigns + persists one for any pal added before this existed (palFolder.tabFromRecord assigns
// it up front for anything added from here on). Returns null if the pal isn't in the open
// workspace at all.
async function ensurePalSessionId(palPath) {
    if (!currentWorkspace) return null;
    const pal = currentWorkspace.pals.find(p => p.path === palPath);
    if (!pal) return null;
    if (!pal.sessionId) {
        pal.sessionId = crypto.randomUUID();
        await workspaceStore.saveWorkspace(currentWorkspacePath, currentWorkspace);
    }
    return pal.sessionId;
}

ipcMain.handle("app:checkVersion", () => versionCheck.checkForUpdate());
// file:// URIs (e.g. an agent-generated image path clicked in the console) go through
// shell.openPath instead of shell.openExternal — openPath takes a raw filesystem path and
// opens it with the OS-default app directly, avoiding URL-encoding edge cases (spaces,
// parens — a real workspace path like "PalBuilder\Fred (2)" has both) that shell.openExternal's
// URL handling could otherwise mishandle. Non-file URLs (https links from the app menu, etc.)
// keep going through shell.openExternal as before.
ipcMain.handle("app:openExternal", (event, url) => {
    if (url.startsWith("file://")) {
        const filePath = decodeURIComponent(url.replace(/^file:\/\/\/?/, ""));
        return shell.openPath(filePath);
    }
    return shell.openExternal(url);
});
ipcMain.handle("app:getInfo", () => {
    const buildInfo = versionCheck.readLocalBuildInfo();
    return {
        version: (buildInfo && buildInfo.version) || app.getVersion(),
        commit: buildInfo && buildInfo.commit || null,
        buildDate: buildInfo && buildInfo.date || null
    };
});

ipcMain.handle("settings:describe", () => palsyncSettings.describe());
ipcMain.handle("settings:update", (event, { key, value }) => palsyncSettings.update(key, value));

// Per-pal push-validation switch (title-bar slider). Same store pal_push reads on every push.
ipcMain.handle("validation:get", (event, palGuid) => ({ enabled: !validationSwitch.isOff(palGuid) }));
ipcMain.handle("validation:set", (event, { palGuid, enabled }) => {
    const saved = validationSwitch.setOff(palGuid, !enabled);
    return { ok: saved, enabled: !validationSwitch.isOff(palGuid) };
});

ipcMain.handle("deps:check", () => dependencyCheck.checkAll());
ipcMain.handle("deps:installChromium", async () => {
    return dependencyCheck.installChromium(chunk => {
        if (mainWindow) mainWindow.webContents.send("deps:installChromiumOutput", chunk);
    });
});

// Shared picker for the two File-menu "default location" settings — a plain native directory
// dialog (no custom renderer UI needed for this), seeded with the current setting if one's
// already set. Canceling leaves the existing setting untouched.
async function chooseDefaultDir({ title, current, onPick }) {
    if (!mainWindow) return;
    const { filePaths, canceled } = await dialog.showOpenDialog(mainWindow, {
        title,
        defaultPath: current || undefined,
        properties: ["openDirectory", "createDirectory"]
    });
    if (canceled || !filePaths.length) return;
    await onPick(filePaths[0]);
}

function buildMenu() {
    const template = [
        ...(process.platform === "darwin" ? [{ label: app.name, role: "appMenu" }] : []),
        {
            label: "File",
            submenu: [
                {
                    label: "PalSync Settings…",
                    click: () => { if (mainWindow) mainWindow.webContents.send("settings:open"); }
                },
                {
                    label: "Browsers…",
                    click: () => { if (mainWindow) mainWindow.webContents.send("browsers:open"); }
                },
                { type: "separator" },
                {
                    label: "Default Workspace File Location…",
                    click: () => chooseDefaultDir({
                        title: "Choose default location for new workspace files",
                        current: appState.getDefaultWorkspaceSaveDir(userDataDir()),
                        onPick: dir => appState.setDefaultWorkspaceSaveDir(userDataDir(), dir)
                    })
                },
                {
                    label: "Default Pal Folder Location…",
                    click: () => chooseDefaultDir({
                        title: "Choose default location for pal project folders",
                        current: appState.getDefaultPalFolderDir(userDataDir()),
                        onPick: dir => appState.setDefaultPalFolderDir(userDataDir(), dir)
                    })
                },
                { type: "separator" },
                { role: "quit" }
            ]
        },
        {
            label: "Edit",
            submenu: [
                { role: "undo" }, { role: "redo" }, { type: "separator" },
                { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }
            ]
        },
        {
            label: "View",
            submenu: [
                { role: "reload" }, { role: "forceReload" }, { role: "toggleDevTools" }, { type: "separator" },
                { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, { type: "separator" },
                { role: "togglefullscreen" }
            ]
        },
        { label: "Window", role: "windowMenu" },
        {
            label: "Help",
            submenu: [
                {
                    label: "Check Dependencies…",
                    click: () => { if (mainWindow) mainWindow.webContents.send("deps:open"); }
                },
                {
                    label: "Help Video",
                    click: () => shell.openExternal("https://downloads.cloudpiston.com/chip-1.mp4")
                },
                { type: "separator" },
                {
                    label: "API Documentation",
                    // Static docs links, not a live per-cloud Get*APIUrl call (which would need
                    // its own session/credentials) - Chip is built primarily for the agent, not
                    // for a human interactively exploring the API, so this is scoped down to
                    // static links rather than the full Java-IDE-style viewer.
                    submenu: [
                        { label: "Transaction API", click: () => shell.openExternal("https://secure.cloudpiston.com/cpal/cp-api/transaction/index.html") },
                        { label: "Web API", click: () => shell.openExternal("https://secure.cloudpiston.com/cpal/cp-api/web/index.html") },
                        { label: "Console API", click: () => shell.openExternal("https://secure.cloudpiston.com/cpal/cp-api/console/index.html") }
                    ]
                },
                { type: "separator" },
                {
                    label: "About Chip Pal Builder",
                    click: () => { if (mainWindow) mainWindow.webContents.send("about:open"); }
                }
            ]
        }
    ];
    Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function createWindow() {
    mainWindow = new BrowserWindow({
        width: 1180,
        height: 780,
        title: "Chip Pal Builder",
        icon: path.join(__dirname, "assets", "icon.png"),
        webPreferences: {
            preload: path.join(__dirname, "preload.js"),
            contextIsolation: true,
            nodeIntegration: false
        }
    });

    if (isDev) {
        // Electron can start before the vite dev server is listening; retry until it is.
        const devUrl = "http://localhost:" + (Number(process.env.PALSYNC_DEV_PORT) || 5273);
        mainWindow.webContents.on("did-fail-load", (_e, code, _desc, url, isMainFrame) => {
            if (isMainFrame && code === -102 && url.startsWith(devUrl)) {
                setTimeout(() => {
                    if (!mainWindow.isDestroyed()) mainWindow.loadURL(devUrl);
                }, 500);
            }
        });
        mainWindow.loadURL(devUrl);
        mainWindow.webContents.openDevTools({ mode: "detach" });
    } else {
        mainWindow.loadFile(path.join(__dirname, "..", "..", "dist-renderer", "index.html"));
    }

    mainWindow.webContents.on("did-finish-load", () => {
        if (!appState.hasShownDependencyCheck(userDataDir())) {
            mainWindow.webContents.send("deps:open");
            appState.markDependencyCheckShown(userDataDir());
        }
    });

    mainWindow.on("closed", () => {
        ptyManager.killAll();
        mainWindow = null;
    });
}

// ---- IPC: launcher / workspace ----

ipcMain.handle("workspace:listRecent", async () => {
    return workspaceStore.listRecent(userDataDir());
});

ipcMain.handle("workspace:new", async (event, name) => {
    const saveDir = appState.getDefaultWorkspaceSaveDir(userDataDir());
    const fileName = (name || "workspace") + ".json";
    const { filePath, canceled } = await dialog.showSaveDialog(mainWindow, {
        title: "Save New Workspace",
        defaultPath: saveDir ? path.join(saveDir, fileName) : fileName,
        filters: [{ name: "Palsync Workspace", extensions: ["json"] }]
    });
    if (canceled || !filePath) return null;

    currentWorkspace = workspaceStore.emptyWorkspace(name || path.basename(filePath, ".json"));
    currentWorkspacePath = filePath;
    await workspaceStore.saveWorkspace(currentWorkspacePath, currentWorkspace);
    await workspaceStore.rememberWorkspace(userDataDir(), { name: currentWorkspace.name, filePath });
    return { filePath, workspace: currentWorkspace };
});

ipcMain.handle("workspace:open", async (event, filePath) => {
    let targetPath = filePath;
    if (!targetPath) {
        const { filePaths, canceled } = await dialog.showOpenDialog(mainWindow, {
            title: "Open Workspace",
            filters: [{ name: "Palsync Workspace", extensions: ["json"] }],
            properties: ["openFile"]
        });
        if (canceled || !filePaths.length) return null;
        targetPath = filePaths[0];
    }
    const workspace = await workspaceStore.loadWorkspace(targetPath);
    if (!workspace) return { error: "Could not read workspace file: " + targetPath };
    currentWorkspace = workspace;
    currentWorkspacePath = targetPath;
    await workspaceStore.rememberWorkspace(userDataDir(), { name: workspace.name, filePath: targetPath });
    return { filePath: targetPath, workspace };
});

ipcMain.handle("workspace:save", async () => {
    if (!currentWorkspacePath || !currentWorkspace) return { error: "No workspace open." };
    await workspaceStore.saveWorkspace(currentWorkspacePath, currentWorkspace);
    return { ok: true };
});

// Dashboard-only (see LauncherView's card menu) — these act on a workspace that is NOT the
// currently-open one, so there's no running-agent/leave-workspace flow to worry about here.
ipcMain.handle("workspace:rename", async (event, filePath, newName) => {
    const name = (newName || "").trim();
    if (!name) return { error: "Name cannot be empty." };
    const workspace = await workspaceStore.renameWorkspace(userDataDir(), filePath, name);
    if (!workspace) return { error: "Could not read workspace file: " + filePath };
    return { ok: true, recent: await workspaceStore.listRecent(userDataDir()) };
});

ipcMain.handle("workspace:delete", async (event, filePath) => {
    const recent = await workspaceStore.deleteWorkspace(userDataDir(), filePath);
    return { ok: true, recent };
});

// ---- IPC: add pal (existing folder only, MVP) ----

ipcMain.handle("pal:chooseFolder", async () => {
    // Same base the cloud flow uses: the configured default pal folder, else ~/PalBuilder
    // (only if it exists, so the dialog doesn't fall back to something odd).
    let defaultPath = appState.getDefaultPalFolderDir(userDataDir());
    if (!defaultPath) {
        const fallback = path.join(require("os").homedir(), "PalBuilder");
        defaultPath = fs.existsSync(fallback) ? fallback : undefined;
    }
    const { filePaths, canceled } = await dialog.showOpenDialog(mainWindow, {
        title: "Add Pal — Choose its folder",
        properties: ["openDirectory"],
        defaultPath
    });
    if (canceled || !filePaths.length) return null;
    return filePaths[0];
});

ipcMain.handle("pal:addFromFolder", async (event, folderPath) => {
    if (!currentWorkspace) return { error: "No workspace open." };
    const validation = await palFolder.validatePalFolder(folderPath);
    if (!validation.ok) return { error: validation.reason };

    const alreadyAdded = currentWorkspace.pals.some(p => p.path === folderPath);
    if (alreadyAdded) return { error: "That folder is already open in this workspace." };

    const tab = palFolder.tabFromRecord(folderPath, validation.record);
    currentWorkspace.pals.push(tab);
    currentWorkspace.activeTabIndex = currentWorkspace.pals.length - 1;
    await workspaceStore.saveWorkspace(currentWorkspacePath, currentWorkspace);
    return { tab, workspace: currentWorkspace };
});

ipcMain.handle("pal:checkPalsyncVersion", async (event, palPath) => {
    try { return await palsyncSync.checkPalFolderVersion(palPath); }
    catch (e) { return null; } // never blocks anything else — see palsyncSync.js
});

ipcMain.handle("pal:syncPalsync", async (event, { palPath }) => {
    return palsyncSync.runSync(palPath, chunk => {
        if (mainWindow) mainWindow.webContents.send("pal:syncOutput", chunk);
    });
});

ipcMain.handle("pal:summaries", async () => {
    if (!currentWorkspace) return [];
    const cloudNameByUrl = {};
    for (const c of cloudWizard.listClouds()) cloudNameByUrl[c.url] = c.name;
    return Promise.all(currentWorkspace.pals.map(p => palFolder.readSummary(p, cloudNameByUrl)));
});

ipcMain.handle("pal:setAgent", async (event, { palPath, agentId }) => {
    if (!currentWorkspace) return { error: "No workspace open." };
    const pal = currentWorkspace.pals.find(p => p.path === palPath);
    if (!pal) return { error: "That pal isn't in this workspace." };
    pal.agentId = agentId;
    await workspaceStore.saveWorkspace(currentWorkspacePath, currentWorkspace);
    return { workspace: currentWorkspace };
});

ipcMain.handle("pal:removeFromWorkspace", async (event, palPath) => {
    if (!currentWorkspace) return { error: "No workspace open." };
    const pal = currentWorkspace.pals.find(p => p.path === palPath);
    if (!pal) return { error: "That pal isn't in this workspace." };

    // Only removes the tab/reference from this workspace — never touches the actual folder or
    // its files on disk. Kill its console first if it's running, same as leaving the workspace.
    const composeId = pal.cloudPalId + ":" + pal.path;
    ptyManager.kill(composeId);

    const index = currentWorkspace.pals.indexOf(pal);
    currentWorkspace.pals.splice(index, 1);
    if (currentWorkspace.activeTabIndex > index) {
        currentWorkspace.activeTabIndex -= 1;
    } else if (currentWorkspace.activeTabIndex >= currentWorkspace.pals.length) {
        currentWorkspace.activeTabIndex = Math.max(0, currentWorkspace.pals.length - 1);
    }
    await workspaceStore.saveWorkspace(currentWorkspacePath, currentWorkspace);
    return { workspace: currentWorkspace };
});

// ---- IPC: create-pal wizard (cloud / login / profile / group / create) ----

function sendProgress(line) {
    if (mainWindow) mainWindow.webContents.send("cloud:progress", line);
}

function sendStep(stepEvent) {
    if (mainWindow) mainWindow.webContents.send("cloud:step", stepEvent);
}

// Ordered, human-labeled version of palsync/src/launcher/workspace.js's STEPS — the checklist
// the checkout wizards render. Kept here (not in core) since the label wording is GUI-only
// presentation, not something the CLI/launcher care about.
const CHECKOUT_STEPS = [
    { step: "pull", label: "Pull the pal's files" },
    { step: "lock", label: "Lock the pal" },
    { step: "resources", label: "Fetch dependent resources" },
    { step: "inject", label: "Set up agent context" },
    { step: "register", label: "Register the MCP server" }
];
// create-new-pal has one extra step before the shared checkout steps: creating the pal itself
// on CloudPiston (open-from-cloud skips this — the pal already exists).
const CREATE_STEPS = [{ step: "create", label: "Create the pal on CloudPiston" }, ...CHECKOUT_STEPS, { step: "save", label: "Save the new pal" }];

function addTabToWorkspace(tab) {
    if (!currentWorkspace) return { error: "No workspace open." };
    const alreadyAdded = currentWorkspace.pals.some(p => p.path === tab.path);
    if (alreadyAdded) return { error: "That folder is already open in this workspace." };
    currentWorkspace.pals.push(tab);
    currentWorkspace.activeTabIndex = currentWorkspace.pals.length - 1;
    return workspaceStore.saveWorkspace(currentWorkspacePath, currentWorkspace)
        .then(() => ({ tab, workspace: currentWorkspace }));
}

// Detect whether the default local folder for `name` is already spoken for — either already
// an open tab in this workspace, or already present on disk (from an earlier checkout) — before
// silently landing there. `folderName`, if given, overrides the auto-suggested folder name.
function resolveWorkspaceDir(name, folderName) {
    const baseDir = cloudWizard.defaultWorkspaceDir(name, appState.getDefaultPalFolderDir(userDataDir()));
    if (folderName && folderName.trim()) {
        return path.join(path.dirname(baseDir), folderName.trim());
    }
    return baseDir;
}

function checkFolderConflict(name) {
    const baseDir = cloudWizard.defaultWorkspaceDir(name, appState.getDefaultPalFolderDir(userDataDir()));
    const inWorkspace = !!(currentWorkspace && currentWorkspace.pals.some(p => p.path === baseDir));
    const onDisk = fs.existsSync(baseDir);
    if (!inWorkspace && !onDisk) return { conflict: null, baseDir };
    const suggested = cloudWizard.resolveAvailableDir(baseDir);
    return { conflict: inWorkspace ? "workspace" : "disk", baseDir, suggestedName: path.basename(suggested) };
}

ipcMain.handle("cloud:list", () => cloudWizard.listClouds());

ipcMain.handle("cloud:knownAccounts", (event, cloudUrl) => cloudWizard.knownAccountsForCloud(cloudUrl));

const testAccountIpc = (fn) => (event, args) => {
    try { return Object.assign({ ok: true }, fn(args || {})); }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
};
ipcMain.handle("cloud:testAccounts:list", testAccountIpc(({ url }) => ({ accounts: cloudWizard.listTestAccounts(url) })));
ipcMain.handle("cloud:testAccounts:save", testAccountIpc(({ url, alias, username, password }) => { cloudWizard.saveTestAccount(url, alias, username, password); return {}; }));
ipcMain.handle("cloud:testAccounts:delete", testAccountIpc(({ url, alias }) => ({ deleted: cloudWizard.deleteTestAccount(url, alias) })));

ipcMain.handle("cloud:listCustom", () => cloudWizard.listCustomClouds());

ipcMain.handle("cloud:add", (event, { url, name, username }) => {
    try { cloudWizard.addCloud(url, name, username); return { ok: true }; }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

ipcMain.handle("cloud:delete", (event, key) => {
    try { cloudWizard.deleteCloud(key); return { ok: true }; }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

ipcMain.handle("cloud:rename", (event, { key, name }) => {
    try { cloudWizard.renameCloud(key, name); return { ok: true }; }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

ipcMain.handle("cloud:tryAutoLogin", async (event, { cloudUrl, username }) => {
    const result = await cloudWizard.tryAutoLogin(cloudUrl, username);
    if (result && result.needsOtp) return { ok: false, needsOtp: true, username: result.username };
    return result ? { ok: true, ...result } : { ok: false };
});

ipcMain.handle("cloud:authenticate", async (event, { cloudUrl, username, password, cloudName, otp: otpDeclared, otpCode }) => {
    try {
        const result = await cloudWizard.authenticate(cloudUrl, username, password, cloudName, { otp: !!otpDeclared, otpCode });
        return { ok: true, ...result };
    } catch (e) {
        if (e && e.code === "OTP_REQUIRED") return { needsOtp: true };
        return { error: e && e.message ? e.message : String(e) };
    }
});

// Wizard "enter your code" step for an account whose password is already saved.
ipcMain.handle("cloud:otpLogin", async (event, { cloudUrl, username, code }) => {
    try {
        const result = await cloudWizard.otpLogin(cloudUrl, username, code);
        return { ok: true, ...result };
    } catch (e) {
        return { error: e && e.message ? e.message : String(e) };
    }
});

// ---- IPC: one-time codes (OTP) ----
// The global prompt (OtpPromptModal) answers through otp:submit / otp:cancel; main-process callers
// raise it with otp.requestLogin. See otp.js for the lockout rules.
ipcMain.handle("otp:submit", (event, { id, code }) => otp.submit(id, code));
ipcMain.handle("otp:cancel", (event, id) => otp.cancel(id));
// Manage clouds' "Requires OTP" checkbox — the cloud setting both Chip and palsync read.
ipcMain.handle("cloud:setOtp", (event, { cloudUrl, username, on }) => {
    try { cloudWizard.setCloudOtp(cloudUrl, username, on); return { ok: true }; }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

ipcMain.handle("cloud:accountsOtp", (event, cloudUrl) => cloudWizard.listAccountOtp(cloudUrl));
ipcMain.handle("cloud:addAccount", (event, { cloudUrl, name, username, otp }) => {
    try { cloudWizard.addAccount(cloudUrl, name, username, otp); return { ok: true }; }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

// A pal tab asks, before starting its agent, whether the terminal must first prompt "OTP Code
// Required:" (cloud set to require OTP, or this account known to — and no live session yet).
ipcMain.handle("console:otpCheck", async (event, cwd) => {
    try {
        const rec = await palsyncfile.read(cwd);
        if (!rec || !rec.cloudUrl || !rec.username) return { needed: false };
        const st = otp.otpState(rec.cloudUrl, rec.username);
        return { needed: !!(st.otp && !st.live), cloudUrl: rec.cloudUrl, username: rec.username };
    } catch (e) { return { needed: false }; }
});
ipcMain.handle("console:otpLogin", async (event, { cwd, code }) => {
    try {
        const rec = await palsyncfile.read(cwd);
        return await otp.loginWithCode(rec.cloudUrl, rec.username, code);
    } catch (e) { return { ok: false, error: e && e.message ? e.message : String(e) }; }
});

ipcMain.handle("cloud:listProfiles", async () => {
    try { return { profiles: await cloudWizard.listProfiles() }; }
    catch (e) { return { error: e.message }; }
});

ipcMain.handle("cloud:listGroups", async (event, profileId) => {
    try { return { groups: await cloudWizard.listGroups(profileId) }; }
    catch (e) { return { error: e.message }; }
});

ipcMain.handle("cloud:checkFolder", (event, name) => checkFolderConflict(name));

ipcMain.handle("cloud:checkoutSteps", () => CHECKOUT_STEPS);
ipcMain.handle("cloud:createSteps", () => CREATE_STEPS);

ipcMain.handle("cloud:searchTemplates", async (event, search) => {
    try { return { templates: await cloudWizard.searchTemplates(search) }; }
    catch (e) { return { error: e.message }; }
});

ipcMain.handle("cloud:getTemplate", async (event, token) => {
    try { return { template: await cloudWizard.getTemplate(token) }; }
    catch (e) { return { error: e.message }; }
});

ipcMain.handle("cloud:createAndMaterialize", async (event, { profile, groupIds, name, description, category, templateId, agentKey, folderName }) => {
    if (!currentWorkspace) return { error: "No workspace open." };
    try {
        sendStep({ step: "create", status: "start" });
        const created = await cloudWizard.createPal({ profileId: profile.profileId, groupIds, name, description, category, templateId });
        sendStep({ step: "create", status: "done" });
        const workspaceDir = resolveWorkspaceDir(created.name, folderName);
        const tab = await cloudWizard.materialize({ profile, palGuid: created.guid, palName: created.name, workspaceDir, agentKey, onLog: sendProgress, onStep: sendStep });
        // PalBuilder saves immediately after creating a pal; do the same. Non-fatal — see saveNewPal.
        sendStep({ step: "save", status: "start" });
        const saved = await cloudWizard.saveNewPal(workspaceDir);
        sendStep({ step: "save", status: saved.saved ? "done" : "error" });
        if (!saved.saved) sendProgress("The new pal was created, but its first save did not complete (" + saved.reason + ").");
        return addTabToWorkspace(tab);
    } catch (e) {
        return { error: e && e.message ? e.message : String(e) };
    }
});

ipcMain.handle("cloud:listPals", async (event, { profileId, groupId }) => {
    try { return { pals: await cloudWizard.listPals(profileId, groupId) }; }
    catch (e) { return { error: e.message }; }
});

ipcMain.handle("cloud:openAndMaterialize", async (event, { profile, pal, agentKey, folderName, forceLock }) => {
    if (!currentWorkspace) return { error: "No workspace open." };
    try {
        const workspaceDir = resolveWorkspaceDir(pal.name, folderName);
        const tab = await cloudWizard.materialize({ profile, palGuid: pal.guid, palName: pal.name, workspaceDir, agentKey, onLog: sendProgress, onStep: sendStep, forceLock });
        return addTabToWorkspace(tab);
    } catch (e) {
        return { error: e && e.message ? e.message : String(e), lockBlocked: e && e.lockBlocked || null };
    }
});

// ---- IPC: agents ----

ipcMain.handle("agents:list", async () => {
    return agentLaunch.detectAgents();
});

// ---- IPC: browser registry (global — not per-workspace) ----

ipcMain.handle("browsers:list", () => browserConfig.load(userDataDir()));

ipcMain.handle("browsers:add", async (event, browser) => {
    try { return { ok: true, registry: await browserConfig.add(userDataDir(), browser) }; }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

ipcMain.handle("browsers:update", async (event, { id, fields }) => {
    try { return { ok: true, registry: await browserConfig.update(userDataDir(), id, fields) }; }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

ipcMain.handle("browsers:remove", async (event, id) => {
    try { return { ok: true, registry: await browserConfig.remove(userDataDir(), id) }; }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

ipcMain.handle("browsers:setDefault", async (event, id) => {
    try { return { ok: true, registry: await browserConfig.setDefault(userDataDir(), id) }; }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

ipcMain.handle("browsers:chooseExecutable", async () => {
    const filters = process.platform === "win32"
        ? [{ name: "Programs", extensions: ["exe"] }]
        : process.platform === "darwin"
            ? [{ name: "Applications", extensions: ["app"] }]
            : [];
    const defaultPath = process.platform === "win32" ? "C:\\Program Files"
        : process.platform === "darwin" ? "/Applications" : undefined;
    const { filePaths, canceled } = await dialog.showOpenDialog(mainWindow, {
        title: "Choose browser executable",
        defaultPath,
        filters,
        properties: process.platform === "darwin" ? ["openFile", "openDirectory"] : ["openFile"]
    });
    if (canceled || !filePaths.length) return null;
    return filePaths[0];
});

// ---- IPC: pal test-workflow ribbon (Web / Console / Transaction) ----

ipcMain.handle("pal:listWorkflowFiles", async (event, { palPath, kind }) => {
    try { return await workflowList.listWorkflowFiles(palPath, kind, await ensurePalSessionId(palPath)); }
    catch (e) { return { error: e && e.message ? e.message : String(e), files: [] }; }
});

ipcMain.handle("pal:testWorkflow", async (event, { palPath, kind, browserId, mode, workflowName, action, profileId, transactionMode }) => {
    try {
        const res = await testWorkflow.testWorkflow(palPath, kind, workflowName, await ensurePalSessionId(palPath), action, profileId, transactionMode);
        let opened = null;
        let qrDataUrl = null;
        if (res.ran && res._previewUrl) {
            if (mode === "qr") {
                // The raw URL is rendered into an image right here and never leaves the main
                // process as text — only the PNG data URL crosses into the renderer.
                qrDataUrl = await qrCode.qrDataUrlFor(res._previewUrl);
            } else {
                const registry = await browserConfig.load(userDataDir());
                const browser = registry.browsers.find(b => b.id === (browserId || registry.defaultId));
                opened = await browserLaunch.launchInBrowser(res._previewUrl, browser);
            }
        }
        // _previewUrl is credential-bearing — never send it to the renderer (same rule the
        // CLI/MCP side already follows for it).
        const safe = Object.assign({}, res);
        delete safe._previewUrl;
        delete safe.rawToken;
        return { result: safe, opened, qrDataUrl };
    } catch (e) {
        return { error: e && e.message ? e.message : String(e) };
    }
});

// ---- IPC: pal tunnel workflow panel ----

ipcMain.handle("pal:listTunnelWorkflows", async (event, palPath) => {
    try { return tunnelWorkflow.listWorkflows(palPath); }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

ipcMain.handle("pal:runTunnel", async (event, { palPath, action, workflow, payload }) => {
    try {
        const chipSessionId = await ensurePalSessionId(palPath);
        const res = await tunnelWorkflow.runTunnel(palPath, { action, workflow, payload, chipSessionId });
        // creds carry a short-lived password — never let it leave the main process.
        const safe = Object.assign({}, res);
        delete safe.creds;
        return { result: safe };
    } catch (e) {
        return { error: e && e.message ? e.message : String(e) };
    }
});

// ---- IPC: pal Web Services (Console/Transaction REST workflows) ----

ipcMain.handle("pal:webServicesCheckLogin", async (event, palPath) => {
    try { return await webServicesWorkflow.checkLogin(palPath); }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

ipcMain.handle("pal:webServicesLogin", async (event, { environmentUrl, username, password }) => {
    try { return webServicesWorkflow.login(environmentUrl, username, password); }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

ipcMain.handle("pal:webServicesLogout", async (event, { environmentUrl, username }) => {
    try { return webServicesWorkflow.logout(environmentUrl, username); }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

ipcMain.handle("pal:runWebServicesWorkflow", async (event, { palPath, engine, postData }) => {
    try { return { result: await webServicesWorkflow.runWorkflow(palPath, engine, postData) }; }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

ipcMain.handle("pal:webServicesEndpoint", async (event, { palPath, engine }) => {
    try { return await webServicesWorkflow.describeEndpoint(palPath, engine); }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

// ---- IPC: pal server-side debug window ----

ipcMain.handle("pal:fetchDebug", async (event, palPath) => {
    // No chipSessionId here on purpose — see debugWorkflow.js's header comment: this is the
    // human opening the Debug panel, not the agent, and the two need to stay distinguishable.
    try { return { result: await debugWorkflow.fetchDebug(palPath) }; }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

// ---- IPC: pal_stats telemetry (pal-level panel + workspace-level rollup) ----

ipcMain.handle("pal:fetchStats", async (event, palPath) => {
    try { return { result: palStatsWorkflow.statsForPal(palPath) }; }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

ipcMain.handle("workspace:fetchStats", async (event, filePath) => {
    try { return { result: await palStatsWorkflow.statsForWorkspace(filePath) }; }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

// ---- IPC: Images side-panel (pal's shipped /images vs staged /assets) ----

ipcMain.handle("pal:listImages", async (event, workspaceDir, kind) => {
    try { return { result: await imagesPanel.listImages(workspaceDir, kind) }; }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

// ---- IPC: clipboard bridge (workspace titlebar button) ----

ipcMain.handle("clipboard:read", async () => {
    try { return { result: await clipboardPanel.readClipboard() }; }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

ipcMain.handle("clipboard:readLatestAgentFile", async (event, palPath) => {
    try { return { result: await clipboardPanel.readLatestAgentFile(palPath) }; }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

ipcMain.handle("clipboard:save", async (event, { palPath, item }) => {
    try { return { result: await clipboardPanel.saveClipboard(palPath, item) }; }
    catch (e) { return { error: e && e.message ? e.message : String(e) }; }
});

// ---- IPC: console (pty) ----

ipcMain.handle("console:start", async (event, { palId, agentId, cwd, cols, rows }) => {
    const agent = agentLaunch.resolveAgent(agentId);
    if (!agent) return { error: "Unknown agent: " + agentId };
    if (ptyManager.isRunning(palId)) return { ok: true, alreadyRunning: true };

    // On PATH is not the same as runnable: a corrupt/blocked/wrong-architecture claude.exe makes
    // Windows show "This app can't run on your PC" and the pty just dies with "Access is denied"
    // and exit code 1. Probe first so the tab can say what's actually wrong.
    if (dependencyCheck.HEALTH_PROBE_IDS.has(agentId)) {
        const probe = await dependencyCheck.probeVersion(agent.command);
        if (!probe.ok) {
            return { error: agent.label + " is installed but won't run (`" + agent.command + " --version` failed: " +
                probe.error + "). Reinstall it, or check that antivirus/AppLocker isn't blocking it, then reopen this tab." };
        }
    }

    // OTP: the tab's terminal prompts "OTP Code Required:" BEFORE asking for this (ConsoleTab calls
    // console:otpCheck / console:otpLogin first). Defense in depth only: if it somehow didn't, refuse
    // rather than start an agent that could only fail on its first call.
    try {
        const rec = await palsyncfile.read(cwd);
        if (rec && rec.cloudUrl && rec.username) {
            const st = otp.otpState(rec.cloudUrl, rec.username);
            if (st.otp && !st.live) return { error: "OTP Code Required: reopen this tab and enter your one-time code when asked." };
        }
    } catch (e) { /* unreadable record: let the normal launch path report it */ }

    const chipSessionId = await ensurePalSessionId(cwd);
    try {
        await agentLaunch.ensureMcpRegistered(agentId, cwd, chipSessionId);
    } catch (e) {
        return { error: "Could not register MCP for " + agent.label + ": " + e.message };
    }

    // Pi has no per-pal config file to carry PALSYNC_MCP_BIN/PALSYNC_CHIP_SESSION_ID (see
    // agentLaunch.js's ensureMcpRegistered) — those reach its native extension only via the
    // spawned `pi` process's own environment, which its `...process.env` spread then forwards
    // down into the MCP child it spawns.
    // Session name ("chip-<pal>") lets other Claude sessions find this one via ListAgents.
    let sessionPalName = null;
    try { sessionPalName = ((await palsyncfile.read(cwd)) || {}).palName; } catch (e) { /* name is cosmetic */ }
    const spawnEnv = agentId === "pi" ? agentLaunch.piSpawnEnv(chipSessionId) : undefined;

    try {
        ptyManager.start(
            palId,
            // cols/rows from the renderer's already-fitted xterm instance (ConsoleTab.jsx waits
            // for termReady before calling startConsole) — without these, node-pty spawns at its
            // hardcoded 80x24 default regardless of the real terminal size, and nothing corrects
            // it until a later resize event happens to fire (the "resizing fixes it" bug: the
            // agent CLI wraps its interactive input box assuming the stale 80-col width while
            // xterm renders it into a much wider visible area, producing garbled/duplicated text).
            { command: agent.command, args: agent.args.concat(require("palsync/src/launcher/agents").sessionArgs(agent, sessionPalName || path.basename(cwd), "chip")), cwd, cols, rows, env: spawnEnv },
            data => { if (mainWindow) mainWindow.webContents.send("console:data:" + palId, data); },
            exitCode => { if (mainWindow) mainWindow.webContents.send("console:exit:" + palId, exitCode); }
        );
        consoleCwds.set(palId, cwd);
    } catch (e) {
        // A spawn failure here (agent.command not actually resolvable at exec time, even if the
        // picker's own PATH check found it a moment ago) used to throw straight out of this IPC
        // handler with nothing on the renderer side ever looking at the result — silent blank
        // terminal, no explanation. Surface it instead.
        return { error: "Could not launch " + agent.label + ": " + (e && e.message ? e.message : String(e)) };
    }
    return { ok: true };
});

ipcMain.on("console:write", (event, { palId, data }) => ptyManager.write(palId, data));
ipcMain.on("console:resize", (event, { palId, cols, rows }) => ptyManager.resize(palId, cols, rows));
ipcMain.handle("console:kill", (event, palId) => { ptyManager.kill(palId); return { ok: true }; });
// Only one workspace is ever open at a time, so leaving it (back to the launcher) should stop
// every running agent/MCP process, not just leave them orphaned in the background.
ipcMain.handle("console:killAll", () => { ptyManager.killAll(); return { ok: true }; });
ipcMain.handle("console:anyRunning", () => ptyManager.anyRunning());

// ---- app lifecycle ----

// Fires on the primary instance when a second launch is attempted (and immediately exits itself
// via the lock check above) — focus the existing window instead of doing nothing, so a stray
// second launch is at least visibly a no-op rather than silently invisible.
app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
});

app.whenReady().then(() => { buildMenu(); createWindow(); otp.startKeepalive(runningOtpAccounts); });

app.on("window-all-closed", async () => {
    ptyManager.killAll();
    // Telemetry sessionEnd — bounded so a slow/unreachable collector can't hold the app open.
    try { await Promise.race([palSession.endAllSessions(), new Promise((r) => setTimeout(r, 2000))]); } catch (e) { /* telemetry is best-effort */ }
    if (process.platform !== "darwin") app.quit();
});

app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
