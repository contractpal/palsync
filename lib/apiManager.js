"use strict";
// Ported from the extension's out/cloudpistonAPIManager.js.
// vscode stripped: the 401 branch no longer calls vscode.window.showErrorMessage; it
// clears the session fields (as before) and logs to stderr. Everything on the wire —
// endpoints, headers, gzip, the task.xml.gz multipart field, lock-header handling — is
// kept identical to the extension so requests match byte-for-byte.
const zlib = require("zlib");
const { CloudPistonXMLBuilder, CloudPistonXMLParser, fixOrderSensitiveShapes, buildOrderSensitiveShapes } = require("./xmlParser");
const { PalLockInfo } = require("./lockInfo");
const { OtpRequiredError } = require("./otpError");

class CloudPistonAPIManager {
    static async fetchAPI(session, endpoint, headers, task, retriedOtp) {
        // OTP accounts (session.otpAccount): the server wants EITHER a login carrying a one-time
        // code (username "OTP~<code>~<user>", real password) OR a live session token (plain
        // username, password "STP~<token>"). A code-less password login is INVALIDOTP — a failed
        // attempt toward lockout — so with neither a code nor a token we must not hit the network
        // at all: adopt a token another process stored in the keychain, else throw OTP_REQUIRED.
        if (session.otpAccount && !session.otpToken && !session.otpCode) {
            const adopted = typeof session.refreshOtpToken === "function" ? session.refreshOtpToken(undefined) : null;
            if (adopted) session.otpToken = adopted;
            else throw new OtpRequiredError(session.environment.url, session.username, "no active session");
        }
        // headers.set (not append) so the 402-adopt retry below can re-enter without duplicating values.
        headers.set("Product-ID", "Chip Pal Builder");
        headers.set("ContractPal-Version", "0.0.0.0");
        const authUser = session.otpCode ? "OTP~" + session.otpCode + "~" + session.username : session.username;
        const authPass = session.otpToken ? "STP~" + session.otpToken : session.password;
        headers.set("Authorization", "Basic " + Buffer.from(authUser + ":" + authPass).toString("base64"));
        headers.set("ContractPal-Ignore-Version", "true"); //TODO change to setting
        // Identifies which specific agent+pal window this request came from — set by Chip
        // (never by the plain CLI) so the server can eventually distinguish concurrent Chip
        // sessions on the same pal instead of treating every request as the same anonymous
        // client. Absent entirely when session.chipSessionId isn't set.
        if (session.chipSessionId) headers.set("Chip-Session-ID", session.chipSessionId);
        let formData = new FormData();
        if (task !== undefined) {
            let taskXML;
            if (endpoint === "SyncDataSet.do") {
                taskXML = buildOrderSensitiveShapes(task, false, true);
            }
            else {
                taskXML = buildOrderSensitiveShapes(task, false);
            }
            const compressedTask = zlib.gzipSync(taskXML);
            formData.append("task.xml.gz", new Blob([compressedTask], { type: "text/xml" }));
        }
        const path = "/cpbuilder/" + (endpoint === "Ping.do" ? endpoint : session.userId + "/" + endpoint);
        const resp = await fetch(session.environment.url + path, {
            method: "POST",
            headers: headers,
            body: formData
        });
        // Transport outcome for callers that must tell an HTTP failure apart from an empty 200 —
        // fetchAPI maps BOTH to `undefined`, which made a declined request look like a lost
        // connection. Overwritten by every call; only meaningful immediately after one.
        session.lastTransport = { endpoint: endpoint, status: resp.status, ok: resp.ok, bytes: null };
        // 402 = the OTP session token expired (server idle TTL; CCARealm/BasicAuthenticatorEx).
        // Unlike a 401 it does not count toward lockout. Another process may have already logged
        // in again and stored a newer token — adopt it once and retry; otherwise stop: the human
        // must supply a code. NEVER fall back to the stored password (see top of this function).
        if (resp.status === 402) {
            const used = session.otpToken;
            session.otpToken = undefined;
            session.otpAccount = true;
            if (!retriedOtp && typeof session.refreshOtpToken === "function") {
                const fresh = session.refreshOtpToken(used);
                if (fresh && fresh !== used) {
                    session.otpToken = fresh;
                    return this.fetchAPI(session, endpoint, headers, task, true);
                }
            }
            throw new OtpRequiredError(session.environment.url, session.username, "session expired");
        }
        if (!resp.ok) {
            console.error("Cloudpiston API failed: " + resp.status);
            if (resp.status === 401) {
                session.password = undefined;
                session.userId = undefined;
                console.error("Failed to log in: invalid username or password");
            }
            return undefined;
        }
        if (session.otpToken && typeof session.touchOtp === "function") session.touchOtp();
        const auth = resp.headers.get("cp-auth");
        if (auth !== null && auth !== "") {
            session.sessionAuthToken = auth;
        }
        const lockHeaders = resp.headers.get("Lock-Information");
        if (lockHeaders !== null) {
            const lockInfoArray = Buffer.from(lockHeaders, "base64").toString().split(",");
            // lockGranted is a string "true"/"false"; the extension's Boolean(lockInfoArray[4])
            // is buggy (Boolean("false") === true). Compare the string so the flag is usable.
            session.lockInfo = new PalLockInfo(lockInfoArray[0], lockInfoArray[1], lockInfoArray[2], lockInfoArray[3], lockInfoArray[4] === "true");
        }
        const respBuf = Buffer.from(await resp.arrayBuffer());
        session.lastTransport.bytes = respBuf.length;
        // Defensive: the extension assumes every 200 body is gzipped and calls unzipSync
        // unconditionally, which throws "unexpected end of file" on an empty body. The
        // server returns an empty 200 (no body, no Lock-Information) when it declines a
        // request — e.g. a lock it won't grant. Treat that as "no result" so callers can
        // fail cleanly (LockPal.do -> abort without save) instead of crashing in zlib.
        if (respBuf.length === 0) {
            return undefined;
        }
        const xmlString = zlib.unzipSync(respBuf);
        const result = CloudPistonXMLParser().parse(xmlString)["com.contractpal.composer.ComposerResult"];
        // See xmlParser.js's fixOrderSensitiveShapes: the primary parse groups each DataList
        // row's / Data pair's cells by tag name (string vs null), losing original column order.
        // Reconstruct it from the same raw XML before anything else touches the result.
        return fixOrderSensitiveShapes(xmlString, result);
    }

    static async authenticate(session) {
        const headers = new Headers({
            "profileId": "-1",
            "palId": "-1",
            // Asks the server to include a telemetry auth token in the Ping ComposerResult.
            "cp-request-telemetry": "true"
        });
        return await this.fetchAPI(session, "Ping.do", headers, undefined);
    }

    static async getProfileList(session) {
        const headers = new Headers({
            "profileId": "-1",
            "palId": "-1"
        });
        return await this.fetchAPI(session, "GetProfileList.do", headers, undefined);
    }

    static async getGroupList(session, profileId) {
        const headers = new Headers({
            "profileId": profileId,
            "palId": "-1"
        });
        return await this.fetchAPI(session, "GetGroupList.do", headers, undefined);
    }

    static async getPalList(session, profileId, groupId, options) {
        const headers = new Headers({
            "profileId": profileId,
            "groupId": groupId,
            "palId": "-1"
        });
        const task = {
            "com.contractpal.pal.PalSearch": {
                exactName: options?.exactName !== undefined ? options.exactName : false,
                exactDescription: options?.exactDescription !== undefined ? options.exactDescription : false,
                exactCategory: options?.exactCategory !== undefined ? options.exactCategory : false,
                exactPublisher: options?.exactPublisher !== undefined ? options.exactPublisher : false,
                startRecord: options?.startRecord !== undefined ? options.startRecord : 0,
                includeTest: options?.includeTest !== undefined ? options.includeTest : false,
                includeInstalled: options?.includeInstalled !== undefined ? options.includeInstalled : false,
                matchAny: options?.matchAny !== undefined ? options.matchAny : false
            }
        };
        return await this.fetchAPI(session, "GetPalList.do", headers, task);
    }

    static async getPal(session, palId) {
        const headers = new Headers({
            "palId": palId,
            "profileId": "-1",
            "repository-Hint": "false"
        });
        return await this.fetchAPI(session, "GetPal.do", headers, undefined);
    }

    // Per-file read (what PalBuilder uses when you expand a file). Verified live against
    // secure.cloudpiston.com on a repository pal (2026-10-21): the endpoint is spelled CheckOut.do
    // (capital O); fileType is SINGULAR ("fragment", not "fragments"); checkout must be "false" for
    // a read (true takes a PalBuilder checkout). Reply is a ComposerResult whose palFile.content is
    // base64. A name the pal does not hold is NOT an error — it answers success with empty content.
    static async checkOutFile(session, palId, fileType, fileName) {
        const headers = new Headers({
            "palId": palId,
            "profileId": "-1",
            "fileType": fileType,
            "fileName": fileName,
            "checkout": "false"
        });
        return await this.fetchAPI(session, "CheckOut.do", headers, undefined);
    }

    // List the activation keys available to a profile (the dropdown the create-pal wizard
    // shows). Same list pattern as profiles/groups/pals; profileId in the header.
    static async getKeysForBuilder(session, profileId) {
        const headers = new Headers({
            "profileId": profileId,
            "palId": "-1"
        });
        return await this.fetchAPI(session, "GetKeysForBuilder.do", headers, undefined);
    }

    // Create a brand-new pal. No lock (the pal does not exist yet); profileId in the header,
    // groupIds inside palInfoEx. Server mints the id + guid and returns them in the result.
    static async createPal(session, profileId, palInfoEx) {
        const headers = new Headers({
            "profileId": profileId,
            "palId": "-1",
            "repository-Hint": "false"
        });
        const task = {
            "PalInfoEx": palInfoEx
        };
        return await this.fetchAPI(session, "CreatePalFromBuilder.do", headers, task);
    }

    // opts.sourceControlEnabled mirrors GetPal.do's ComposerResult.sourceControlEnabled — only
    // when true does the server expect/honor the Source-Commit headers. opts.commitMessage is a
    // human-readable summary of the change; leave it unset for exploratory/testing pushes (the
    // server still gets Source-Commit: false so it knows no commit was intended).
    // opts.repositoryPayload (repository pals only) is the ready-made Repository-Payload header value
    // (see src/core/repoPayload.js). Without it the server writes no repository rows at all.
    static async savePal(session, pal, palId, { sourceControlEnabled = false, commitMessage = null, repositoryPayload = null } = {}) {
        if (session.lockInfo === undefined) {
            throw Error("Pal lock required");
        }
        const headers = new Headers({
            "palId": palId,
            "profileId": "-1",
            "repository-Hint": "false",
            "lock-information": session.lockInfo.toHeaderString()
        });
        if (repositoryPayload) {
            headers.append("Repository-Payload", repositoryPayload);
        }
        if (sourceControlEnabled) {
            headers.append("Source-Commit", commitMessage ? "true" : "false");
            if (commitMessage) {
                headers.append("Source-Commit-Message", Buffer.from(commitMessage, "utf8").toString("base64"));
            }
        }
        const task = {
            "com.contractpal.palbuilder.PalBuilderRequest": {
                pal: pal,
                operation: "UPDATE",
                includeDependencies: false,
                platformMetaData: { palFirst: false }
            }
        };
        return await this.fetchAPI(session, "ProcessPalBuilder.do", headers, task);
    }

    static async lockPal(session, palId, forceLock) {
        const headers = new Headers({
            "palId": palId,
            "profileId": "-1",
            "repository-Hint": "false",
        });
        if (forceLock) {
            headers.append("Lock-Force", "1");
        }
        return await this.fetchAPI(session, "LockPal.do", headers, undefined);
    }

    static async unlockPal(session, palId) {
        if (session.lockInfo === undefined) {
            throw Error("Pal lock required");
        }
        const headers = new Headers({
            "palId": palId,
            "profileId": "-1",
            "repository-Hint": "false",
            "lock-information": session.lockInfo.toHeaderString()
        });
        return await this.fetchAPI(session, "UnlockPal.do", headers, undefined);
    }

    // Retrieve the pal's server-side c.debug(...) buffer (verified live against test-vm1, July
    // 2026): Ping.do with palId + retrieveDebug headers returns a ComposerResult whose
    // `serverData` is the base64 of the accumulated debug text. CONSUME-ONCE PER TIER: fetchAPI
    // (above) tags the request with Chip-Session-ID when session.chipSessionId is set, so the
    // server keeps a second-tier debug buffer per agent session — reading clears only that
    // session's own copy, not the human's PalBuilder IDE view or any other Chip session's.
    static async retrieveDebug(session, palId) {
        const headers = new Headers({
            "profileId": "-1",
            "palId": palId,
            "retrieveDebug": "true"
        });
        return await this.fetchAPI(session, "Ping.do", headers, undefined);
    }

    // Mint tunnel credentials for a pal (verified live against test-vm1, July 2026). No lock, no
    // body. Returns a ComposerResult carrying { tunnelUrl, tunnelUsername, tunnelPassword }:
    // tunnelUsername is "TB-" + the pal's guid, tunnelPassword is a SHORT-LIVED token (~5 min) —
    // mint on demand and re-mint on a 401 from the tunnel endpoint, never persist.
    static async createTunnel(session, palId) {
        const headers = new Headers({
            "palId": palId,
            "profileId": "-1",
            "repository-Hint": "false"
        });
        return await this.fetchAPI(session, "CreateTunnel.do", headers, undefined);
    }

    // Test a workflow (the builder's "Test pal" action). Returns fresh validationResults — the
    // workflow-COMPILE feedback that ProcessPalBuilder.do (save) does not surface — plus, when
    // the workflow validates, a runnable `token` URL. workflowType is "Console" | "Web" | "Pal"
    // ("Pal" is the Transaction engine). Requires a held lock. Ported from the extension's
    // testWorkflow; endpoint is "Test" + workflowType + ".do".
    static async testWorkflow(session, palId, workflowType) {
        if (session.lockInfo === undefined) {
            throw Error("Pal lock required");
        }
        const headers = new Headers({
            "profileId": "-1",
            "Lock-Information": session.lockInfo.toHeaderString(),
            "palId": palId
        });
        return await this.fetchAPI(session, "Test" + workflowType + ".do", headers, undefined);
    }

    // Provision dataset TABLES on the server from the saved pal's dataset definitions. The pal
    // must be saved first (the definitions come from the saved pal, not this call). Ported from
    // the extension's syncDataSets. SyncDataSet.do is serialized with oneListGroup (see fetchAPI).
    //
    // recreateDataSets=true sends the "Recreate-Dataset: true" header, which DROPS AND REBUILDS
    // the tables — DESTROYING ALL ROWS. Callers MUST gate this behind explicit confirmation;
    // never pass true by default.
    static async syncDataSets(session, palId, recreateDataSets, dataSetNames) {
        if (session.lockInfo === undefined) {
            throw Error("Pal lock required");
        }
        const headers = new Headers({
            "profileId": "-1",
            "lock-information": session.lockInfo.toHeaderString(),
            "palId": palId
        });
        if (recreateDataSets) {
            headers.append("Recreate-Dataset", "true");
        }
        const list = [];
        dataSetNames.forEach((name) => { list.push({ string: name }); });
        const task = { list: list };
        return await this.fetchAPI(session, "SyncDataSet.do", headers, task);
    }

    // Read-only dataset query — hard-coded QUERY_DATASET operation, dataset mode.
    // Evidence: com/contractpal/palbuilder/PalBuilderRequest.java Operation.QUERY_DATASET,
    // com/contractpal/palbuilder/DatasetFilter.java view:false (dataset, not DataView),
    // com/contractpal/palbuilder/DatasetQueryResult.java totalRecords/columns/data.
    // This method never acquires a lock and never calls save/sync/recreate paths.
    //
    // Identity contract, verified live against secure.cloudpiston.com (2026-09-02) and matching
    // PalServiceManager.getDatasetData() + PalbuilderTaskConnector.runTask():
    //   * header palId is the SESSION-SCOPED INTERNAL id (what the desktop client keeps in
    //     connector.palId), header profileId is "-1" — as runTask sends for ProcessPalBuilder.do.
    //     Putting the PAL-SE guid in the palId HEADER is what made this call return HTTP 200 with
    //     a ZERO-BYTE body (the server's way of rejecting a malformed PalBuilder request).
    //   * body palId is the STABLE PAL-SE GUID and body profileId is the REAL profile id — both
    //     are required together: the internal id in the body answers "Pal not found", a body
    //     profileId of "-1" answers "Error decrypting Secure ID", and omitting it answers
    //     "Secure ID is null".
    //   * NO lock is required (verified: identical success with and without lock-information),
    //     which is why the two dataset tools stay needsLock:false.
    static async queryDataset(session, resolved, filter) {
        const headers = new Headers({
            "profileId": "-1",
            "palId": resolved.id,
            "repository-Hint": "false"
        });
        const task = {
            "com.contractpal.palbuilder.PalBuilderRequest": {
                operation: "QUERY_DATASET",
                palId: resolved.guid,
                profileId: resolved.profileId,
                datasetFilter: filter
            }
        };
        return await this.fetchAPI(session, "ProcessPalBuilder.do", headers, task);
    }

    // Pal-store templates. `search` is a plain request parameter (verified live 2026-10-06 against
    // test-vm1: query-string and multipart-field forms both filter; a request HEADER and a task body
    // are silently ignored and return everything). Appended to the endpoint so fetchAPI's path
    // building carries it. Server matches it case-insensitively against name, description,
    // categories and industries only. Needs no pal and no lock.
    static async searchTemplates(session, search) {
        const headers = new Headers({
            "profileId": "-1",
            "palId": "-1"
        });
        const endpoint = "SearchTemplates.do" + (search ? "?search=" + encodeURIComponent(search) : "");
        return await this.fetchAPI(session, endpoint, headers, undefined);
    }

    // One template's full record: same PalFile shape as a SearchTemplates row, but with the
    // preview image in `content` (the search rows leave it empty). Param name verified live on
    // test-vm1 2026-10-06 — `template`/`token`/`id` all answer "Template not specified".
    static async getTemplate(session, templateId) {
        const headers = new Headers({
            "profileId": "-1",
            "palId": "-1"
        });
        return await this.fetchAPI(session, "GetTemplate.do?templateId=" + encodeURIComponent(templateId), headers, undefined);
    }

    static async getPlatformInfo(session, palId) {
        if (session.lockInfo === undefined) {
            throw Error("Pal lock required");
        }
        const headers = new Headers({
            "profileId": "-1",
            "repository-Hint": "false",
            "lock-information": session.lockInfo.toHeaderString(),
            "palId": palId
        });
        const task = {
            "com.contractpal.palbuilder.PalBuilderRequest": {
                operation: "GET_PLATFORM_INFO",
                includeDependencies: false
            }
        };
        return await this.fetchAPI(session, "ProcessPalBuilder.do", headers, task);
    }
}

module.exports = { CloudPistonAPIManager };
