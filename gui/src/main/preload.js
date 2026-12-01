"use strict";
const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("palsyncGui", {
    checkVersion: () => ipcRenderer.invoke("app:checkVersion"),
    openExternal: (url) => ipcRenderer.invoke("app:openExternal", url),
    getAppInfo: () => ipcRenderer.invoke("app:getInfo"),
    onOpenAbout: (callback) => {
        const listener = () => callback();
        ipcRenderer.on("about:open", listener);
        return () => ipcRenderer.removeListener("about:open", listener);
    },

    describeSettings: () => ipcRenderer.invoke("settings:describe"),
    updateSetting: (key, value) => ipcRenderer.invoke("settings:update", { key, value }),
    onOpenSettings: (callback) => {
        const listener = () => callback();
        ipcRenderer.on("settings:open", listener);
        return () => ipcRenderer.removeListener("settings:open", listener);
    },

    checkDependencies: () => ipcRenderer.invoke("deps:check"),
    installChromium: () => ipcRenderer.invoke("deps:installChromium"),
    onInstallChromiumOutput: (callback) => {
        const listener = (event, chunk) => callback(chunk);
        ipcRenderer.on("deps:installChromiumOutput", listener);
        return () => ipcRenderer.removeListener("deps:installChromiumOutput", listener);
    },
    onOpenDependencyCheck: (callback) => {
        const listener = () => callback();
        ipcRenderer.on("deps:open", listener);
        return () => ipcRenderer.removeListener("deps:open", listener);
    },

    listRecentWorkspaces: () => ipcRenderer.invoke("workspace:listRecent"),
    newWorkspace: (name) => ipcRenderer.invoke("workspace:new", name),
    openWorkspace: (filePath) => ipcRenderer.invoke("workspace:open", filePath),
    saveWorkspace: () => ipcRenderer.invoke("workspace:save"),
    renameWorkspace: (filePath, name) => ipcRenderer.invoke("workspace:rename", filePath, name),
    deleteWorkspace: (filePath) => ipcRenderer.invoke("workspace:delete", filePath),

    chooseFolder: () => ipcRenderer.invoke("pal:chooseFolder"),
    addPalFromFolder: (folderPath) => ipcRenderer.invoke("pal:addFromFolder", folderPath),
    removePalFromWorkspace: (palPath) => ipcRenderer.invoke("pal:removeFromWorkspace", palPath),
    palSummaries: () => ipcRenderer.invoke("pal:summaries"),
    setPalAgent: (palPath, agentId) => ipcRenderer.invoke("pal:setAgent", { palPath, agentId }),

    listAgents: () => ipcRenderer.invoke("agents:list"),

    // One-time codes (OTP). Agent start asks in the tab's own terminal (console.otpCheck/otpLogin);
    // the modal below is only the fallback for Chip-initiated calls made while an agent owns the
    // terminal (ribbon/tunnel/debug on an expired session, the keepalive). The main process raises
    // otp:prompt; the renderer's single OtpPromptModal answers with otp.submit / otp.cancel.
    otp: {
        submit: (id, code) => ipcRenderer.invoke("otp:submit", { id, code }),
        cancel: (id) => ipcRenderer.invoke("otp:cancel", id),
        onPrompt: (callback) => {
            const listener = (event, prompt) => callback(prompt);
            ipcRenderer.on("otp:prompt", listener);
            return () => ipcRenderer.removeListener("otp:prompt", listener);
        },
        onClose: (callback) => {
            const listener = (event, payload) => callback(payload);
            ipcRenderer.on("otp:close", listener);
            return () => ipcRenderer.removeListener("otp:close", listener);
        }
    },

    cloud: {
        listClouds: () => ipcRenderer.invoke("cloud:list"),
        knownAccounts: (cloudUrl) => ipcRenderer.invoke("cloud:knownAccounts", cloudUrl),
        listCustomClouds: () => ipcRenderer.invoke("cloud:listCustom"),
        listTestAccounts: (url) => ipcRenderer.invoke("cloud:testAccounts:list", { url }),
        saveTestAccount: (url, alias, username, password) => ipcRenderer.invoke("cloud:testAccounts:save", { url, alias, username, password }),
        deleteTestAccount: (url, alias) => ipcRenderer.invoke("cloud:testAccounts:delete", { url, alias }),
        addCloud: (url, name, username) => ipcRenderer.invoke("cloud:add", { url, name, username }),
        deleteCloud: (key) => ipcRenderer.invoke("cloud:delete", key),
        renameCloud: (key, name) => ipcRenderer.invoke("cloud:rename", { key, name }),
        tryAutoLogin: (cloudUrl, username) => ipcRenderer.invoke("cloud:tryAutoLogin", { cloudUrl, username }),
        authenticate: (cloudUrl, username, password, cloudName, otp, otpCode) => ipcRenderer.invoke("cloud:authenticate", { cloudUrl, username, password, cloudName, otp, otpCode }),
        otpLogin: (cloudUrl, username, code) => ipcRenderer.invoke("cloud:otpLogin", { cloudUrl, username, code }),
        accountsOtp: (cloudUrl) => ipcRenderer.invoke("cloud:accountsOtp", cloudUrl),
        addAccount: (cloudUrl, name, username, otp) => ipcRenderer.invoke("cloud:addAccount", { cloudUrl, name, username, otp }),
        setOtp: (cloudUrl, username, on) => ipcRenderer.invoke("cloud:setOtp", { cloudUrl, username, on }),
        listProfiles: () => ipcRenderer.invoke("cloud:listProfiles"),
        listGroups: (profileId) => ipcRenderer.invoke("cloud:listGroups", profileId),
        checkFolder: (name) => ipcRenderer.invoke("cloud:checkFolder", name),
        checkoutSteps: () => ipcRenderer.invoke("cloud:checkoutSteps"),
        createSteps: () => ipcRenderer.invoke("cloud:createSteps"),
        createAndMaterialize: (opts) => ipcRenderer.invoke("cloud:createAndMaterialize", opts),
        searchTemplates: (search) => ipcRenderer.invoke("cloud:searchTemplates", search),
        getTemplate: (token) => ipcRenderer.invoke("cloud:getTemplate", token),
        listPals: (profileId, groupId) => ipcRenderer.invoke("cloud:listPals", { profileId, groupId }),
        openAndMaterialize: (opts) => ipcRenderer.invoke("cloud:openAndMaterialize", opts),
        onProgress: (callback) => {
            const listener = (event, line) => callback(line);
            ipcRenderer.on("cloud:progress", listener);
            return () => ipcRenderer.removeListener("cloud:progress", listener);
        },
        onStep: (callback) => {
            const listener = (event, stepEvent) => callback(stepEvent);
            ipcRenderer.on("cloud:step", listener);
            return () => ipcRenderer.removeListener("cloud:step", listener);
        }
    },

    browsers: {
        list: () => ipcRenderer.invoke("browsers:list"),
        add: (browser) => ipcRenderer.invoke("browsers:add", browser),
        update: (id, fields) => ipcRenderer.invoke("browsers:update", { id, fields }),
        remove: (id) => ipcRenderer.invoke("browsers:remove", id),
        setDefault: (id) => ipcRenderer.invoke("browsers:setDefault", id),
        chooseExecutable: () => ipcRenderer.invoke("browsers:chooseExecutable")
    },
    onOpenBrowsers: (callback) => {
        const listener = () => callback();
        ipcRenderer.on("browsers:open", listener);
        return () => ipcRenderer.removeListener("browsers:open", listener);
    },

    listWorkflowFiles: (palPath, kind) => ipcRenderer.invoke("pal:listWorkflowFiles", { palPath, kind }),
    testWorkflow: (palPath, kind, browserId, mode, workflowName, action, profileId, transactionMode) => ipcRenderer.invoke("pal:testWorkflow", { palPath, kind, browserId, mode, workflowName, action, profileId, transactionMode }),

    listTunnelWorkflows: (palPath) => ipcRenderer.invoke("pal:listTunnelWorkflows", palPath),
    runTunnel: (palPath, action, workflow, payload) => ipcRenderer.invoke("pal:runTunnel", { palPath, action, workflow, payload }),

    webServicesCheckLogin: (palPath) => ipcRenderer.invoke("pal:webServicesCheckLogin", palPath),
    webServicesLogin: (environmentUrl, username, password) => ipcRenderer.invoke("pal:webServicesLogin", { environmentUrl, username, password }),
    webServicesLogout: (environmentUrl, username) => ipcRenderer.invoke("pal:webServicesLogout", { environmentUrl, username }),
    runWebServicesWorkflow: (palPath, engine, postData) => ipcRenderer.invoke("pal:runWebServicesWorkflow", { palPath, engine, postData }),
    webServicesEndpoint: (palPath, engine) => ipcRenderer.invoke("pal:webServicesEndpoint", { palPath, engine }),

    fetchDebug: (palPath) => ipcRenderer.invoke("pal:fetchDebug", palPath),

    fetchPalStats: (palPath) => ipcRenderer.invoke("pal:fetchStats", palPath),
    fetchWorkspaceStats: (filePath) => ipcRenderer.invoke("workspace:fetchStats", filePath),

    // kind: "images" (pal's shipped /images, matching pal.json images.entry filenames) | "assets"
    // (staged /assets, most-recent-first — see contextInject.js's "Creating new files" section).
    listImages: (palPath, kind) => ipcRenderer.invoke("pal:listImages", palPath, kind),

    getValidationEnabled: (palGuid) => ipcRenderer.invoke("validation:get", palGuid),
    setValidationEnabled: (palGuid, enabled) => ipcRenderer.invoke("validation:set", { palGuid, enabled }),

    readClipboard: () => ipcRenderer.invoke("clipboard:read"),
    readLatestAgentClipboardFile: (palPath) => ipcRenderer.invoke("clipboard:readLatestAgentFile", palPath),
    saveClipboard: (palPath, item) => ipcRenderer.invoke("clipboard:save", { palPath, item }),

    checkPalsyncVersion: (palPath) => ipcRenderer.invoke("pal:checkPalsyncVersion", palPath),
    syncPalsync: (palPath) => ipcRenderer.invoke("pal:syncPalsync", { palPath }),
    onSyncOutput: (callback) => {
        const listener = (event, chunk) => callback(chunk);
        ipcRenderer.on("pal:syncOutput", listener);
        return () => ipcRenderer.removeListener("pal:syncOutput", listener);
    },

    startConsole: (palId, agentId, cwd, cols, rows) => ipcRenderer.invoke("console:start", { palId, agentId, cwd, cols, rows }),
    otpCheckForConsole: (cwd) => ipcRenderer.invoke("console:otpCheck", cwd),
    otpLoginForConsole: (cwd, code) => ipcRenderer.invoke("console:otpLogin", { cwd, code }),
    writeToConsole: (palId, data) => ipcRenderer.send("console:write", { palId, data }),
    resizeConsole: (palId, cols, rows) => ipcRenderer.send("console:resize", { palId, cols, rows }),
    killConsole: (palId) => ipcRenderer.invoke("console:kill", palId),
    killAllConsoles: () => ipcRenderer.invoke("console:killAll"),
    anyConsolesRunning: () => ipcRenderer.invoke("console:anyRunning"),
    onConsoleData: (palId, callback) => {
        const channel = "console:data:" + palId;
        const listener = (event, data) => callback(data);
        ipcRenderer.on(channel, listener);
        return () => ipcRenderer.removeListener(channel, listener);
    },
    onConsoleExit: (palId, callback) => {
        const channel = "console:exit:" + palId;
        const listener = (event, code) => callback(code);
        ipcRenderer.on(channel, listener);
        return () => ipcRenderer.removeListener(channel, listener);
    }
});
