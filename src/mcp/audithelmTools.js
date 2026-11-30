"use strict";
// AuditHelm MCP tools. Registered only when AuditHelm is configured (AUDITHELM_CP_USER,
// AUDITHELM_CP_PASS, AUDITHELM_API_KEY), so pal sessions without AuditHelm pay zero tool bytes.
// They never touch the pal session or lock (needsCtx:false).
const { z } = require("zod");
const { createClient, audithelmConfig, isConfigured, errorResult } = require("../core/audithelm");

const clientIdShape = { clientId: z.number().int().positive() };
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };

function result(value) {
    return Object.assign({}, value, { message: JSON.stringify(value) });
}

function failure(err) {
    const out = errorResult(err);
    return Object.assign(out, { toolError: true, message: JSON.stringify(out) });
}

function makeTool(name, title, description, inputShape, annotations, invoke) {
    return {
        name, title, description, inputShape, annotations,
        needsCtx: false,
        async run(ctx, args = {}) {
            const client = (ctx && ctx.audithelmClient) || createClient({ config: audithelmConfig() });
            try {
                return result(await invoke(client, args));
            } catch (err) {
                if (err && err.name === "AuditHelmError") return failure(err);
                throw err;
            }
        }
    };
}

const AUDITHELM_TOOLS = [
    makeTool("audithelm_clients", "List AuditHelm clients",
        "List the AuditHelm workspace's clients (clientId, name, host, status). Start here to find a clientId.",
        {}, READ, client => client.clients()),
    makeTool("audithelm_triage", "Triage an AuditHelm client",
        "One compact SEO triage for a client: latest check, active findings, failing rule results, Search Console totals and top queries/pages. all:true also returns passing rules.",
        Object.assign({ all: z.boolean().optional() }, clientIdShape), READ,
        (client, a) => client.triage(a.clientId, { all: !!a.all })),
    makeTool("audithelm_striking_distance", "Find striking-distance queries",
        "Search Console queries ranking between minPos (8) and maxPos (20) with at least minImpressions (100), sorted by estimated click upside. groupedByPage:true groups queries under the exact ranking page URL; groupedByPage:false (older data) returns separate pages and queries lists.",
        Object.assign({
            minImpressions: z.number().min(0).optional(),
            minPos: z.number().min(0).optional(),
            maxPos: z.number().min(0).optional()
        }, clientIdShape), READ,
        (client, a) => client.strikingDistance(a.clientId, a)),
    makeTool("audithelm_crawl_pages", "List crawled pages",
        "Crawled pages of the client's latest completed check: URL, status, redirect, title, meta description, canonical, H1.",
        clientIdShape, READ, (client, a) => client.crawlPages(a.clientId)),
    makeTool("audithelm_dataforseo", "Read DataForSEO summary",
        "Latest complete DataForSEO snapshot for a client: backlink totals and PageSpeed/Lighthouse lab scores.",
        clientIdShape, READ, (client, a) => client.dataForSeo(a.clientId)),
    makeTool("audithelm_update_finding", "Update an AuditHelm finding",
        "Change a finding's status, assignee, or note. status Dismissed requires dismissReason. Statuses: Open, In progress, Awaiting client, Awaiting platform, Resolved, Dismissed.",
        {
            findingId: z.number().int().positive(),
            status: z.string().optional(),
            assignee: z.string().optional(),
            note: z.string().optional(),
            dismissReason: z.string().optional()
        },
        { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
        (client, a) => client.updateFinding(a)),
    makeTool("audithelm_recheck", "Start an AuditHelm check",
        "Queue a new paid check for a client. Returns state already_running (not an error) when one is in progress.",
        clientIdShape,
        { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        (client, a) => client.recheck(a.clientId))
];

function audithelmTools(env = process.env) {
    return isConfigured(env) ? AUDITHELM_TOOLS : [];
}

module.exports = { AUDITHELM_TOOLS, audithelmTools };
