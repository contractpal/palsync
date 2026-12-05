"use strict";
// `palsync audithelm <subcommand>`: the CLI face of src/core/audithelm.js (same operations as the
// audithelm_* MCP tools). Offline from the pal: no pal login or lock is needed. login/logout keep
// the AuditHelm secrets in the OS keychain; link/status work on the workspace (--dir or cwd).
// Secrets are read only from files or a hidden prompt, never from argv, and are never printed.
const fs = require("fs");
const path = require("path");
const { createClient, audithelmConfig, resolveClientId } = require("../core/audithelm");
const credentials = require("../core/audithelmCredentials");

const USAGE = [
    "Usage:",
    "  palsync audithelm login [--api-key-file <path>] [--user-file <path> --pass-file <path>] [--endpoint <url>]",
    "  palsync audithelm logout",
    "  palsync audithelm link [clientId] [--domain <host>] [--dir <ws>]",
    "  palsync audithelm status [--json] [--dir <ws>]",
    "  palsync audithelm clients [--json]",
    "  palsync audithelm triage [clientId] [--all] [--json]",
    "  palsync audithelm striking-distance [clientId] [--min-impressions 100] [--min-pos 8] [--max-pos 20] [--json]",
    "  palsync audithelm crawl-pages [clientId] [--json]",
    "  palsync audithelm dataforseo [clientId] [--json]",
    "  palsync audithelm keyword-metrics [clientId] <keyword...> [--location <name|code>] [--language <lang>] [--refresh] [--json]",
    "  palsync audithelm keyword-ideas [clientId] --mode <seeds|site|competitor_ranked|gap> [seed...] [--domain <host>] [--competitor <host>] [--location <name|code>] [--language <lang>] [--limit <n>] [--min-volume <n>] [--refresh] [--json]",
    "  palsync audithelm update-finding <findingId> [--status <s>] [--assignee <profileId>] [--note <text>] [--dismiss-reason <text>] [--json]",
    "  palsync audithelm recheck [clientId] [--json]",
    "  palsync audithelm link-checks [clientId] [--all] [--json]",
    "  palsync audithelm page-facts [clientId] [--url <pageUrl>] [--json]",
    "  palsync audithelm requirements [reqId...] [--json]",
    "",
    "clientId defaults to the client linked to the workspace (--dir or cwd) by `palsync audithelm link`.",
    "link-checks shows only broken links (non-OK state or HTTP >= 400); --all shows every link.",
    "keyword-metrics takes one keyword per argument, so commas stay inside a keyword; a first argument that is a number is the clientId.",
    "keyword-ideas: seeds mode takes 1-20 seeds, one per argument; --domain is optional for site (defaults to the client's domain) and required for competitor_ranked (the competitor's host), --competitor is required for gap (the competitor's host), --limit defaults to 200.",
    "login without --api-key-file asks for the ahk_ key with a hidden prompt. Saved values live in the OS keychain.",
    "Config order: env vars, then the saved login, then (user/pass only) the workspace's palsync CloudPiston login.",
    "Environment: AUDITHELM_CP_USER, AUDITHELM_CP_PASS (web service Basic Auth), AUDITHELM_API_KEY (ahk_ workspace key),",
    "             AUDITHELM_ENDPOINT (optional; defaults to the AuditHelm production endpoint)."
].join("\n");

const VALUE_FLAGS = {
    "--min-impressions": "minImpressions", "--min-pos": "minPos", "--max-pos": "maxPos",
    "--status": "status", "--assignee": "assignee", "--note": "note", "--dismiss-reason": "dismissReason",
    "--dir": "dir", "--domain": "domain", "--url": "url", "--endpoint": "endpoint",
    "--location": "location", "--language": "language", "--mode": "mode",
    "--competitor": "competitorDomain", "--limit": "limit", "--min-volume": "minVolume",
    "--api-key-file": "apiKeyFile", "--user-file": "userFile", "--pass-file": "passFile"
};
const CLIENT_ID_SUBS = ["triage", "striking-distance", "crawl-pages", "dataforseo", "keyword-metrics", "keyword-ideas", "recheck", "link-checks", "page-facts"];
const LOCAL_SUBS = ["login", "logout", "link", "status"];

function parse(argv) {
    const out = { positional: [], json: false, all: false, help: false };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        const eq = a.indexOf("=");
        const flag = a.startsWith("--") && eq > 0 ? a.slice(0, eq) : a;
        if (a === "--json") out.json = true;
        else if (a === "--all") out.all = true;
        else if (a === "--refresh") out.refresh = true;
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

// keyword-metrics: a leading positive integer is the clientId; every other value is one keyword.
function positionalKeywords(positional) {
    const keywords = positional.slice();
    const clientId = keywords.length && /^[1-9][0-9]*$/.test(keywords[0]) ? keywords.shift() : undefined;
    return { clientId, keywords };
}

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
    "keyword-metrics"(r) {
        line(r.rows.length + " keyword(s), volume location " + (r.location || "-") + ", difficulty location " + (r.difficultyLocation || "-") + ", cost " + (r.cost == null ? 0 : r.cost));
        for (const row of r.rows || []) {
            const difficulty = row.keywordDifficulty == null
                ? (row.difficultyError ? "error: " + row.difficultyError : "null")
                : row.keywordDifficulty;
            line("  " + row.keyword + "  volume " + (row.searchVolume == null ? "null" : row.searchVolume) +
                ", monthly " + (row.monthlySearches == null ? "-" : row.monthlySearches) +
                ", cpc " + (row.cpc == null ? "-" : row.cpc) +
                ", competition " + (row.competition || "-") +
                ", difficulty " + difficulty + (row.fromCache ? " (cached)" : ""));
        }
    },
    "keyword-ideas"(r) {
        line((r.rows || []).length + " idea(s), mode " + (r.mode || "-") + ", volume location " + (r.location || "-") +
            ", language " + (r.language || "-") + ", cost " + (r.cost == null ? 0 : r.cost) + (r.truncated ? " (truncated)" : ""));
        for (const row of r.rows || []) {
            line("  " + row.keyword + "  volume " + (row.searchVolume == null ? "null" : row.searchVolume) +
                ", cpc " + (row.cpc == null ? "-" : row.cpc) +
                ", competition " + (row.competition || "-") +
                (row.rankPosition == null ? "" : ", rank " + row.rankPosition + (row.rankUrl ? " " + row.rankUrl : "")) +
                (row.fromCache ? " (cached)" : ""));
        }
    },
    "update-finding"(r) {
        line("Finding " + r.findingId + (r.changed ? " updated: " + JSON.stringify(r.changes) : " unchanged."));
    },
    "link-checks"(r) {
        line(r.count + (r.brokenOnly ? " broken" : "") + " link(s) of " + r.totalLinks + " from check " + (r.checkId || "none") + (r.truncated ? " (truncated)" : ""));
        for (const l of r.links || []) line("  " + (l.statusCode || "-") + " " + l.state + "  " + l.url + (l.sourceUrl ? "  (on " + l.sourceUrl + ")" : "") + (l.reason ? " - " + l.reason : ""));
    },
    "page-facts"(r) {
        line(r.count + " page(s) from check " + (r.checkId || "none") + (r.truncated ? " (truncated)" : ""));
        for (const p of r.pages || []) {
            line("  " + p.pageUrl);
            line("    lang " + (p.htmlLang || "-") + ", viewport " + (p.viewport || "-") + ", headings " + JSON.stringify(p.headingLevels == null ? null : p.headingLevels));
        }
    },
    requirements(r) {
        line(r.count + " requirement(s)");
        for (const q of r.requirements || []) line("  " + q.reqId + "  " + q.title + (q.remediationHint ? " - " + q.remediationHint : ""));
    },
    recheck(r) {
        if (r.state === "already_running") line(r.message);
        else line("Check " + r.checkId + " " + r.state + (r.state === "queued" ? " (position " + r.position + " of " + r.total + ")" : "") + ".");
    }
};

// Reads a secret with no echo. On a TTY: raw mode, prompt on stderr. Piped stdin: the first line.
function promptHidden(label) {
    return new Promise((resolve, reject) => {
        const stdin = process.stdin;
        if (!stdin.isTTY) {
            let data = "";
            stdin.setEncoding("utf8");
            stdin.on("data", chunk => { data += chunk; });
            stdin.on("end", () => resolve(data.split(/\r?\n/)[0]));
            stdin.on("error", reject);
            return;
        }
        process.stderr.write(label);
        let value = "";
        stdin.setRawMode(true);
        stdin.resume();
        stdin.setEncoding("utf8");
        const onData = chunk => {
            for (const ch of chunk) {
                if (ch === "\r" || ch === "\n" || ch === "\u0004") {
                    stdin.setRawMode(false);
                    stdin.pause();
                    stdin.removeListener("data", onData);
                    process.stderr.write("\n");
                    resolve(value);
                    return;
                }
                if (ch === "\u0003") {
                    stdin.setRawMode(false);
                    stdin.pause();
                    stdin.removeListener("data", onData);
                    process.stderr.write("\n");
                    reject(new Error("Cancelled."));
                    return;
                }
                if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
                else value += ch;
            }
        };
        stdin.on("data", onData);
    });
}

// Removes one trailing \r?\n only: spaces are kept, because they can be part of a secret.
function stripNewline(text) {
    return String(text || "").replace(/\r?\n$/, "");
}

// File contents without the trailing newline. The error names the flag, never the content.
function readSecretFile(file, flag) {
    let text;
    try { text = fs.readFileSync(path.resolve(file), "utf8"); } catch (e) { throw new Error(flag + ": cannot read the file (" + (e.code || "error") + ")."); }
    const value = stripNewline(text);
    if (!value) throw new Error(flag + ": the file is empty.");
    return value;
}

async function login(opts, { keychain, readSecret }) {
    if (!!opts.userFile !== !!opts.passFile) throw new Error("Give --user-file and --pass-file together.");
    const values = {};
    values.apiKey = opts.apiKeyFile
        ? readSecretFile(opts.apiKeyFile, "--api-key-file")
        : stripNewline(await (readSecret || promptHidden)("AuditHelm API key (ahk_...): "));
    if (!values.apiKey) throw new Error("No API key given.");
    if (!values.apiKey.startsWith("ahk_")) throw new Error("The API key must be an AuditHelm ahk_ workspace key (Settings > Integrations).");
    if (opts.userFile) {
        values.user = readSecretFile(opts.userFile, "--user-file");
        values.pass = readSecretFile(opts.passFile, "--pass-file");
    }
    if (opts.endpoint) {
        if (!/^https?:\/\//i.test(opts.endpoint)) throw new Error("--endpoint must be an http(s) URL.");
        values.endpoint = opts.endpoint;
    }
    const saved = credentials.save(values, { keychain });
    line("Saved AuditHelm " + saved.join(", ") + " in the OS keychain.");
    if (!values.user) line("No web service user/pass saved: AuditHelm uses AUDITHELM_CP_USER/AUDITHELM_CP_PASS or the workspace's palsync login.");
    return 0;
}

function logout({ keychain }) {
    const removed = credentials.clear({ keychain });
    line("Removed saved AuditHelm " + removed.join(", ") + " from the OS keychain.");
    return 0;
}

async function link(opts, workspaceDir, client) {
    const given = opts.positional[0];
    if (given != null) {
        if (!/^[1-9][0-9]*$/.test(given)) throw new Error("clientId must be a positive integer.");
        const host = opts.domain ? credentials.normalizeHost(opts.domain) : null;
        credentials.writeLink(workspaceDir, { clientId: given, host });
        return { ok: true, clientId: Number(given), host, file: credentials.linkPath(workspaceDir) };
    }
    if (!opts.domain) throw new Error("link needs a clientId or --domain <host>.");
    const want = credentials.normalizeHost(opts.domain);
    const all = (await client.clients()).clients || [];
    const matches = all.filter(c => credentials.normalizeHost(c.host) === want);
    if (matches.length !== 1) {
        return { ok: false, error: matches.length ? "ambiguous" : "no_match", domain: want, candidates: matches.length ? matches : all };
    }
    const host = matches[0].host || want;
    credentials.writeLink(workspaceDir, { clientId: matches[0].clientId, host });
    return { ok: true, clientId: Number(matches[0].clientId), host, name: matches[0].name, file: credentials.linkPath(workspaceDir) };
}

function status(config, workspaceDir) {
    const linked = credentials.readLink(workspaceDir);
    const out = {
        ok: true,
        configured: config.missing.length === 0,
        endpoint: config.endpoint,
        sources: Object.assign({}, config.sources),
        missing: config.missing,
        linkedClientId: linked ? linked.clientId : null,
        linkedHost: linked ? linked.host : null,
        workspaceDir
    };
    if (config.keychainError) out.keychain = "unavailable";
    return out;
}

async function runLocal(sub, opts, { env, fetchImpl, keychain, resolvePassword, readSecret, workspaceDir }) {
    if (sub === "login") return login(opts, { keychain, readSecret });
    if (sub === "logout") return logout({ keychain });
    const config = audithelmConfig(env, { workspaceDir, keychain, resolvePassword });
    if (sub === "status") {
        const s = status(config, workspaceDir);
        if (opts.json) { line(JSON.stringify(s, null, 2)); return 0; }
        line("AuditHelm " + (s.configured ? "configured" : "not configured (missing " + s.missing.join(", ") + ")"));
        line("  endpoint: " + s.endpoint + " (" + s.sources.endpoint + ")");
        for (const key of ["apiKey", "user", "pass"]) line("  " + key + ": " + s.sources[key]);
        if (s.keychain) line("  keychain: unavailable");
        line("  linked client: " + (s.linkedClientId ? s.linkedClientId + (s.linkedHost ? " (" + s.linkedHost + ")" : "") : "none (palsync audithelm link)"));
        return 0;
    }
    const client = createClient(Object.assign({ config }, fetchImpl ? { fetchImpl } : {}));
    const r = await link(opts, workspaceDir, client);
    if (opts.json) line(JSON.stringify(r, null, 2));
    else if (r.ok) line("Linked AuditHelm client " + r.clientId + (r.host ? " (" + r.host + ")" : "") + " in " + r.file);
    else {
        process.stderr.write((r.error === "ambiguous" ? "Several AuditHelm clients match " : "No AuditHelm client matches ") + r.domain + ". Candidates:\n");
        for (const c of r.candidates) process.stderr.write("  " + c.clientId + "  " + c.name + "  " + c.host + "\n");
        process.stderr.write("Link one with: palsync audithelm link <clientId>\n");
    }
    return r.ok ? 0 : 1;
}

async function run(argv, { env = process.env, fetchImpl, keychain, resolvePassword, readSecret, cwd } = {}) {
    let opts;
    try { opts = parse(argv); } catch (e) { process.stderr.write(e.message + "\n\n" + USAGE + "\n"); return 2; }
    const sub = (opts.positional.shift() || "").replace(/_/g, "-");
    const known = !!HUMAN[sub] || LOCAL_SUBS.includes(sub);
    if (opts.help || !sub || !known) {
        if (sub && !known) process.stderr.write("Unknown audithelm subcommand: " + sub + "\n\n");
        process.stdout.write(USAGE + "\n");
        return opts.help ? 0 : 2;
    }
    const workspaceDir = path.resolve(opts.dir || cwd || process.cwd());
    if (LOCAL_SUBS.includes(sub)) {
        try {
            return await runLocal(sub, opts, { env, fetchImpl, keychain, resolvePassword, readSecret, workspaceDir });
        } catch (e) {
            const message = e && e.message ? e.message : String(e);
            if (opts.json) line(JSON.stringify({ ok: false, error: (e && e.code) || "error", message }));
            else process.stderr.write("audithelm " + sub + ": " + message + "\n");
            return e && e.code === "invalid_input" ? 2 : 1;
        }
    }
    // keyword-metrics and keyword-ideas take one positional per keyword/seed, so a value may contain
    // a comma. A first positional that is a positive integer is the clientId; otherwise the linked
    // client is used.
    const listSub = sub === "keyword-metrics" || sub === "keyword-ideas";
    const list = listSub ? positionalKeywords(opts.positional) : null;
    let id = list ? list.clientId : opts.positional[0];
    if (sub === "update-finding" && !id) { process.stderr.write(sub + " needs an id.\n\n" + USAGE + "\n"); return 2; }
    const client = createClient(Object.assign({ config: audithelmConfig(env, { workspaceDir, keychain, resolvePassword }) }, fetchImpl ? { fetchImpl } : {}));
    let result;
    try {
        if (CLIENT_ID_SUBS.includes(sub)) id = resolveClientId(id, workspaceDir);
        if (sub === "clients") result = await client.clients();
        else if (sub === "triage") result = await client.triage(id, { all: opts.all });
        else if (sub === "striking-distance") result = await client.strikingDistance(id, opts);
        else if (sub === "crawl-pages") result = await client.crawlPages(id);
        else if (sub === "dataforseo") result = await client.dataForSeo(id);
        else if (sub === "keyword-metrics") result = await client.keywordMetrics(id, { keywords: list.keywords, location: opts.location, language: opts.language, refresh: opts.refresh });
        else if (sub === "keyword-ideas") result = await client.keywordIdeas(id, {
            mode: opts.mode, seeds: list.keywords, domain: opts.domain, competitorDomain: opts.competitorDomain,
            location: opts.location, language: opts.language, limit: opts.limit, minVolume: opts.minVolume, refresh: opts.refresh
        });
        else if (sub === "link-checks") result = await client.linkChecks(id, { brokenOnly: !opts.all });
        else if (sub === "page-facts") result = await client.pageFacts(id, { url: opts.url });
        else if (sub === "requirements") result = await client.requirements(opts.positional.join(","));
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
