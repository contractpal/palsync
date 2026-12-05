"use strict";
// AuditHelm MCP tools. Registered only when AuditHelm is configured (env vars, the keychain login
// saved by `palsync audithelm login`, or the workspace's palsync login for user/pass), so pal
// sessions without AuditHelm pay zero tool bytes. The server registers them later if config
// appears during the session. They never touch the pal session or lock (needsCtx:false).
// clientId is optional: when omitted, the workspace's linked client (.palsync/audithelm.json,
// written by `palsync audithelm link`) is used.
const { z } = require("zod");
const { createClient, audithelmConfig, isConfigured, resolveClientId, errorResult } = require("../core/audithelm");

const clientIdShape = { clientId: z.number().int().positive().optional() };
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const LINKED = " clientId defaults to the client linked to this workspace (palsync audithelm link).";
// Large idea lists exceed the MCP token limit, so the MCP tool asks for fewer rows than the pal default (200).
const MCP_IDEAS_DEFAULT_LIMIT = 50;

function result(value) {
    return Object.assign({}, value, { message: JSON.stringify(value) });
}

function failure(err) {
    const out = errorResult(err);
    return Object.assign(out, { toolError: true, message: JSON.stringify(out) });
}

function workspaceOf(ctx) {
    return (ctx && ctx.workspaceDir) || process.env.PALSYNC_WORKSPACE || process.cwd();
}

function makeTool(name, title, description, inputShape, annotations, invoke) {
    const usesClientId = Object.prototype.hasOwnProperty.call(inputShape, "clientId");
    return {
        name, title, description, inputShape, annotations,
        needsCtx: false,
        async run(ctx, args = {}) {
            const workspaceDir = workspaceOf(ctx);
            try {
                const client = (ctx && ctx.audithelmClient) ||
                    createClient({ config: audithelmConfig(process.env, { workspaceDir }) });
                const input = usesClientId
                    ? Object.assign({}, args, { clientId: resolveClientId(args.clientId, workspaceDir) })
                    : args;
                return result(await invoke(client, input));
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
        "One compact SEO triage for a client: latest check, active findings, failing rule results, Search Console totals and top queries/pages. all:true also returns passing rules." + LINKED,
        Object.assign({ all: z.boolean().optional() }, clientIdShape), READ,
        (client, a) => client.triage(a.clientId, { all: !!a.all })),
    makeTool("audithelm_striking_distance", "Find striking-distance queries",
        "Search Console queries ranking between minPos (8) and maxPos (20) with at least minImpressions (100), sorted by estimated click upside. groupedByPage:true groups queries under the exact ranking page URL; groupedByPage:false (older data) returns separate pages and queries lists." + LINKED,
        Object.assign({
            minImpressions: z.number().min(0).optional(),
            minPos: z.number().min(0).optional(),
            maxPos: z.number().min(0).optional()
        }, clientIdShape), READ,
        (client, a) => client.strikingDistance(a.clientId, a)),
    makeTool("audithelm_crawl_pages", "List crawled pages",
        "Crawled pages of the client's latest completed check: URL, status, redirect, title, meta description, canonical, H1." + LINKED,
        clientIdShape, READ, (client, a) => client.crawlPages(a.clientId)),
    makeTool("audithelm_dataforseo", "Read DataForSEO summary",
        "Latest complete DataForSEO snapshot for a client: backlink totals and PageSpeed/Lighthouse lab scores." + LINKED,
        clientIdShape, READ, (client, a) => client.dataForSeo(a.clientId)),
    makeTool("audithelm_keyword_metrics", "Keyword search volume and difficulty",
        "Google Ads search volume plus DataForSEO Labs keyword difficulty for 1-1000 keywords (max 80 characters each). location is a state/city name like \"Utah\" or \"Provo,Utah,United States\" (a city needs its state), or a Google Ads location code; it defaults to the client's Maps state. Difficulty is country-level. Results are cached for 30 days (fromCache, cost 0). A null searchVolume means Google has no or low data: never treat it as 0. Each client has a monthly keyword-metrics spend cap ($2 default) and the workspace has a DataForSEO cap; exceeding either is an error." + LINKED,
        Object.assign({
            keywords: z.array(z.string().min(1).max(80)).min(1).max(1000),
            location: z.string().optional(),
            language: z.string().optional(),
            refresh: z.boolean().optional()
        }, clientIdShape),
        { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        (client, a) => client.keywordMetrics(a.clientId, a)),
    makeTool("audithelm_keyword_ideas", "New keyword ideas with real search volume",
        "New keyword ideas with real Google search volume from 4 sources. mode seeds = Google Ads keywords_for_keywords; site = keywords_for_site; competitor_ranked = DataForSEO Labs ranked keywords with rankPosition/rankUrl; gap = keywords the competitor ranks for and the client does not. seeds: 1-20 seed keywords (max 80 characters each). Inputs per mode: seeds needs seeds; site uses domain (optional, defaults to the client's domain); competitor_ranked REQUIRES domain set to the competitor's host (it does not default to the client's domain; bad_domain otherwise); gap REQUIRES competitorDomain set to the competitor's host (domain is ignored). Google Ads modes use the client's state/city; Labs modes use the country and include difficulty. location is a state/city name like \"Utah\" or \"Provo,Utah,United States\" (a city needs its state), or a Google Ads location code; it defaults to the client's Maps state. Results are cached for 30 days (fromCache, cost 0), and volume also seeds the keyword_metrics cache. limit defaults to 50 here to keep results small (max 1000; ask for more only when needed); minVolume drops rows below that volume. A null searchVolume means Google has no or low data: never treat it as 0. Ideas cost more than metrics ($0.09 per Google Ads call; Labs $0.012 + $0.00012 per row) and count toward the client keyword cap and the workspace DataForSEO cap. Use keyword_metrics for difficulty on a short list only." + LINKED,
        Object.assign({
            mode: z.enum(["seeds", "site", "competitor_ranked", "gap"]),
            seeds: z.array(z.string().min(1).max(80)).min(1).max(20).optional(),
            domain: z.string().optional(),
            competitorDomain: z.string().optional(),
            location: z.string().optional(),
            language: z.string().optional(),
            limit: z.number().int().min(1).max(1000).optional(),
            minVolume: z.number().min(0).optional(),
            refresh: z.boolean().optional()
        }, clientIdShape),
        { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        (client, a) => client.keywordIdeas(a.clientId, Object.assign({}, a, { limit: a.limit == null ? MCP_IDEAS_DEFAULT_LIMIT : a.limit }))),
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
        "Queue a new paid check for a client. Returns state already_running (not an error) when one is in progress." + LINKED,
        clientIdShape,
        { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        (client, a) => client.recheck(a.clientId)),
    makeTool("audithelm_link_checks", "List broken links",
        "Link checks of the latest check. brokenOnly (default true) keeps rows with a non-OK state or HTTP >= 400." + LINKED,
        Object.assign({ brokenOnly: z.boolean().optional() }, clientIdShape), READ,
        (client, a) => client.linkChecks(a.clientId, { brokenOnly: a.brokenOnly !== false })),
    makeTool("audithelm_page_facts", "Read page facts",
        "Per-page facts of the latest check (lang, viewport, headings, images, links, hreflang, entity, mixed content). url filters to one page." + LINKED,
        Object.assign({ url: z.string().optional() }, clientIdShape), READ,
        (client, a) => client.pageFacts(a.clientId, { url: a.url })),
    makeTool("audithelm_requirements", "Read requirement details",
        "Rule details (title, source, method, explanation, remediation hint). reqIds limits to those rules.",
        { reqIds: z.array(z.string()).optional() }, READ,
        (client, a) => client.requirements(a.reqIds))
];

// options are passed to audithelmConfig (workspaceDir, and keychain/resolvePassword in tests).
function audithelmTools(env = process.env, options = {}) {
    return isConfigured(env, options) ? AUDITHELM_TOOLS : [];
}

module.exports = { AUDITHELM_TOOLS, audithelmTools };
