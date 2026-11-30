"use strict";
// `palsync seo <check>`: one entry for PalSync's SEO tools. lint, schema, drift, and agentic run
// offline on local source (src/core/seoLocal.js, same as MCP pal_seo_check); `seo audit` is the
// rendered-page audit (`palsync seo-audit`, MCP pal_seo_audit).
const path = require("path");
const { runLocalSeo, formatLocalSeo, CHECKS, DEFAULT_BASELINE } = require("../core/seoLocal");

const USAGE = [
    "Usage:",
    "  palsync seo lint    [--domain <host>] [--json] [--dir <ws>]   Head tags, headings, img alt, canonicals, internal links",
    "  palsync seo schema  [--json] [--dir <ws>]                     JSON-LD syntax and Organization/SoftwareApplication/FAQPage/BreadcrumbList fields",
    "  palsync seo drift   --snapshot|--diff [--baseline <file>] [--json] [--dir <ws>]",
    "                      Write or compare the SEO baseline (default " + DEFAULT_BASELINE + ")",
    "  palsync seo agentic [--json] [--dir <ws>]                     robots.txt AI crawlers, llms.txt, 404 / catch-all routing",
    "  palsync seo audit   [--keep-lock] [--no-lighthouse] [--json] [--dir <ws>]  Rendered-page audit of the last push + advisory Lighthouse (same as seo-audit)",
    "",
    "Exit code: 1 when a check reports an error, or when drift --diff finds changes; 2 on bad usage."
].join("\n");

function parse(argv) {
    const out = { json: false, help: false, mode: undefined, dir: undefined, domain: undefined, baseline: undefined };
    const take = (i, flag) => { const v = argv[i]; if (v === undefined || v.startsWith("--")) throw new Error(flag + " requires a value"); return v; };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === "--json") out.json = true;
        else if (a === "--help" || a === "-h") out.help = true;
        else if (a === "--snapshot") out.mode = "snapshot";
        else if (a === "--diff") out.mode = "diff";
        else if (a === "--dir") out.dir = take(++i, a);
        else if (a === "--domain") out.domain = take(++i, a);
        else if (a === "--baseline") out.baseline = take(++i, a);
        else if (/^--(dir|domain|baseline)=/.test(a)) out[a.slice(2, a.indexOf("="))] = a.slice(a.indexOf("=") + 1);
        else throw new Error("Unknown flag for palsync seo: " + a);
    }
    return out;
}

async function run(argv) {
    const check = argv[0] && !argv[0].startsWith("-") ? argv[0] : "";
    if (check === "audit") return require("./syncCommands").run("seo-audit", argv.slice(1));
    let opts;
    try { opts = parse(argv.slice(check ? 1 : 0)); } catch (e) { process.stderr.write(e.message + "\n\n" + USAGE + "\n"); return 2; }
    if (opts.help || !CHECKS.includes(check)) {
        if (check) process.stderr.write("Unknown seo check: " + check + "\n\n");
        process.stdout.write(USAGE + "\n");
        return opts.help ? 0 : 2;
    }
    if (check === "drift" && !opts.mode) { process.stderr.write("seo drift needs --snapshot or --diff.\n\n" + USAGE + "\n"); return 2; }
    const dir = path.resolve(opts.dir || process.cwd());
    const result = runLocalSeo(check, dir, { mode: opts.mode, domain: opts.domain, baseline: opts.baseline });
    process.stdout.write((opts.json ? JSON.stringify(result, null, 2) : formatLocalSeo(result)) + "\n");
    if ((result.errors || 0) > 0) return 1;
    return check === "drift" && result.mode === "diff" && result.drift > 0 ? 1 : 0;
}

module.exports = { run, parse, USAGE };
