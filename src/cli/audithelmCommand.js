"use strict";
// `palsync audithelm <subcommand>`: the CLI face of src/core/audithelm.js (same operations as the
// audithelm_* MCP tools). Offline from the pal: no .palsync.json, login, or lock is needed.
const { createClient, audithelmConfig } = require("../core/audithelm");

const USAGE = [
    "Usage:",
    "  palsync audithelm clients [--json]",
    "  palsync audithelm triage <clientId> [--all] [--json]",
    "  palsync audithelm striking-distance <clientId> [--min-impressions 100] [--min-pos 8] [--max-pos 20] [--json]",
    "  palsync audithelm crawl-pages <clientId> [--json]",
    "  palsync audithelm dataforseo <clientId> [--json]",
    "  palsync audithelm update-finding <findingId> [--status <s>] [--assignee <profileId>] [--note <text>] [--dismiss-reason <text>] [--json]",
    "  palsync audithelm recheck <clientId> [--json]",
    "",
    "Environment: AUDITHELM_CP_USER, AUDITHELM_CP_PASS (web service Basic Auth), AUDITHELM_API_KEY (ahk_ workspace key),",
    "             AUDITHELM_ENDPOINT (optional; defaults to the AuditHelm production endpoint)."
].join("\n");

const VALUE_FLAGS = {
    "--min-impressions": "minImpressions", "--min-pos": "minPos", "--max-pos": "maxPos",
    "--status": "status", "--assignee": "assignee", "--note": "note", "--dismiss-reason": "dismissReason"
};

function parse(argv) {
    const out = { positional: [], json: false, all: false, help: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const eq = a.indexOf("=");
        const flag = a.startsWith("--") && eq > 0 ? a.slice(0, eq) : a;
        if (a === "--json") out.json = true;
        else if (a === "--all") out.all = true;
        else if (a === "--help" || a === "-h") out.help = true;
        else if (VALUE_FLAGS[flag]) {
            const value = eq > 0 && a.startsWith("--") ? a.slice(eq + 1) : argv[++i];
            if (value === undefined) throw new Error(flag + " requires a value");
            out[VALUE_FLAGS[flag]] = value;
        } else if (!a.startsWith("-")) out.positional.push(a);
        else throw new Error("Unknown flag: " + a);
    }
    return out;
}

function line(text) { process.stdout.write(text + "\n"); }

const HUMAN = {
    clients(r) {
        line(r.count + " client(s)");
        for (const c of r.clients || []) line("  " + c.clientId + "  " + c.name + "  " + c.host + "  [" + c.status + "]");
    },
    triage(r) {
        const check = r.check;
        line(r.clientName + " (client " + r.clientId + ")");
        line("  Latest check: " + (check ? "#" + check.checkId + " " + check.status + " " + check.completedAt + ", " + check.pagesAudited + " pages" : "none"));
        line("  Findings: " + r.counts.findingsActive + " active of " + r.counts.findingsTotal);
        for (const f of r.findings) line("    #" + f.findingId + " " + f.reqId + " [" + f.status + ", " + f.priority + "]" + (f.assignee ? " @" + f.assignee : ""));
        line("  Rule results shown: " + r.counts.resultsShown + " of " + r.counts.resultsTotal + " (" + r.resultsFilter + ")");
        for (const x of r.results) line("    " + x.reqId + " " + x.outcome + (x.remediationHint ? " - " + x.remediationHint : ""));
        const sc = r.searchConsole;
        if (!sc) line("  Search Console: no data");
        else {
            line("  Search Console " + sc.periodStart + ".." + sc.periodEnd + ": " + sc.clicks + " clicks, " + sc.impressions + " impressions, pos " + sc.position);
            for (const q of sc.topQueries.slice(0, 5)) line("    q: " + q.label + " (" + q.impressions + " imp, pos " + q.position + ")");
            for (const p of sc.topPages.slice(0, 5)) line("    p: " + p.label + " (" + p.impressions + " imp, pos " + p.position + ")");
        }
    },
    "striking-distance"(r) {
        if (!r.period) { line(r.note); return; }
        line("Striking distance: pos " + r.bounds.minPos + "-" + r.bounds.maxPos + ", >= " + r.bounds.minImpressions + " impressions (" + r.period.start + ".." + r.period.end + ")");
        if (r.groupedByPage) {
            line("  Pages (" + r.pages.length + "), queries grouped by ranking URL:");
            for (const p of r.pages) {
                line("    +" + p.upsideClicks + "  " + p.page + " (" + p.impressions + " imp)");
                for (const q of p.queries) line("        +" + q.upsideClicks + "  " + q.query + " (" + q.impressions + " imp, pos " + q.position.toFixed(1) + ")");
            }
            line("  " + r.note);
            return;
        }
        line("  Pages (" + r.pages.length + "):");
        for (const p of r.pages) line("    +" + p.upsideClicks + "  " + p.label + " (" + p.impressions + " imp, pos " + p.position.toFixed(1) + ")");
        line("  Queries (" + r.queries.length + "):");
        for (const q of r.queries) line("    +" + q.upsideClicks + "  " + q.label + " (" + q.impressions + " imp, pos " + q.position.toFixed(1) + ")");
        line("  " + r.note);
    },
    "crawl-pages"(r) {
        line(r.count + " crawled page(s) from check " + (r.checkId || "none"));
        for (const p of r.pages || []) line("  " + p.statusCode + "  " + p.url + (p.finalUrl && p.finalUrl !== p.url ? " -> " + p.finalUrl : "") + (p.title ? "  \"" + p.title + "\"" : ""));
    },
    dataforseo(r) {
        const d = r.dataForSeo;
        if (!d) { line("No complete DataForSEO snapshot for client " + r.clientId + "."); return; }
        const b = d.backlinks || {};
        line("DataForSEO " + d.period + " (check " + d.checkId + ", " + d.completedAt + ")");
        line("  Backlinks " + (b.backlinks || 0) + ", referring domains " + (b.referringDomains || 0) + " (+" + (b.newReferringDomains || 0) + "/-" + (b.lostReferringDomains || 0) + "), rank " + (b.rank || 0));
        for (const p of d.pageSpeed || []) line("  lab " + (p.labState === "complete" ? p.labScore : p.labState) + "  " + p.url);
    },
    "update-finding"(r) {
        line("Finding " + r.findingId + (r.changed ? " updated: " + JSON.stringify(r.changes) : " unchanged."));
    },
    recheck(r) {
        if (r.state === "already_running") line(r.message);
        else line("Check " + r.checkId + " " + r.state + (r.state === "queued" ? " (position " + r.position + " of " + r.total + ")" : "") + ".");
    }
};

async function run(argv, { env = process.env, fetchImpl } = {}) {
    let opts;
    try { opts = parse(argv); } catch (e) { process.stderr.write(e.message + "\n\n" + USAGE + "\n"); return 2; }
    const sub = (opts.positional.shift() || "").replace(/_/g, "-");
    if (opts.help || !sub || !HUMAN[sub]) {
        if (sub && !HUMAN[sub]) process.stderr.write("Unknown audithelm subcommand: " + sub + "\n\n");
        process.stdout.write(USAGE + "\n");
        return opts.help ? 0 : 2;
    }
    const id = opts.positional[0];
    if (sub !== "clients" && !id) { process.stderr.write(sub + " needs an id.\n\n" + USAGE + "\n"); return 2; }
    const client = createClient(Object.assign({ config: audithelmConfig(env) }, fetchImpl ? { fetchImpl } : {}));
    let result;
    try {
        if (sub === "clients") result = await client.clients();
        else if (sub === "triage") result = await client.triage(id, { all: opts.all });
        else if (sub === "striking-distance") result = await client.strikingDistance(id, opts);
        else if (sub === "crawl-pages") result = await client.crawlPages(id);
        else if (sub === "dataforseo") result = await client.dataForSeo(id);
        else if (sub === "update-finding") result = await client.updateFinding(Object.assign({}, opts, { findingId: id }));
        else result = await client.recheck(id);
    } catch (e) {
        if (!e || e.name !== "AuditHelmError") throw e;
        if (opts.json) line(JSON.stringify({ ok: false, error: e.code, message: e.message }));
        else process.stderr.write("audithelm " + sub + ": " + e.message + "\n");
        return e.code === "invalid_input" ? 2 : 1;
    }
    if (opts.json) line(JSON.stringify(result, null, 2));
    else HUMAN[sub](result);
    return 0;
}

module.exports = { run, parse, USAGE };
