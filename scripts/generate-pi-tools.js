#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { TOOLS } = require("../src/mcp/tools");
const { serializeToolDefinitions } = require("../src/mcp/toolSchema");

const GROUPS = {
    pal_context: ["project", "spec"],
    pal_diff: ["sync", "project"], pal_repo_fetch: ["sync", "project"],
    pal_stats: ["project"],
    pal_impact: ["project"],
    pal_ast: ["project"],
    pal_status: ["project"], pal_validate: ["project", "spec"], pal_testing: ["runtime"],
    pal_test: ["runtime"], pal_tunnel_test: ["runtime"], pal_debug: ["runtime"],
    pal_preview: ["browser"], pal_fetch: ["browser"], pal_screenshot: ["browser"],
    pal_exercise: ["browser", "runtime"], pal_seo_audit: ["browser"], pal_seo_check: ["project"], pal_spec_lint: ["spec"],
    pal_regression: ["spec", "runtime"], pal_capture_baseline: ["runtime"], pal_sync_datasets: ["sync"],
    pal_data_set: ["project"], pal_data_delete: ["project"],
    pal_datalist_set: ["project"], pal_datalist_delete: ["project"],
    pal_dataset_query: ["project", "data"],
    pal_pull: ["sync", "project"], pal_merge: ["sync", "project"], pal_push: ["sync", "project"],
    pal_lock: ["project"], pal_unlock: ["project"], pal_otp_login: ["project"],
    pal_resources: ["sync", "project"]
};
const KEYWORDS = {
    pal_data_set: ["data"], pal_data_delete: ["data"],
    pal_datalist_set: ["datalist", "datalists"], pal_datalist_delete: ["datalist", "datalists"],
    pal_impact: ["impact", "dependents", "dependencies", "blast-radius", "affected"],
    pal_diff: ["diff", "compare"],
    pal_repo_fetch: ["repository", "repo", "fetch", "download", "attachment", "image", "binary"],
    pal_ast: ["ast", "refactor", "rename", "pattern", "structural", "codemod", "search", "rewrite"],
    pal_resources: ["resources", "chain", "module", "cloudpiston", "cpresource"],
    pal_stats: ["stats", "usage", "cost", "tokens", "context", "telemetry", "efficiency"],
    pal_capture_baseline: ["capture", "baseline", "regression"],
    pal_sync_datasets: ["sync", "dataset", "datasets"],
    pal_dataset_query: ["data", "dataset", "datasets", "query"],
    pal_spec_lint: ["goal", "lint"],
    pal_otp_login: ["otp", "login", "code"],
    pal_seo_check: ["seo", "schema", "json-ld", "robots", "llms", "drift", "canonical", "meta"]
};

const definitions = serializeToolDefinitions(TOOLS).map(tool => Object.assign({}, tool, {
    groups: GROUPS[tool.name],
    keywords: Array.from(new Set(KEYWORDS[tool.name] || tool.name.replace(/^pal_/, "").split("_").concat(GROUPS[tool.name].includes("runtime") ? ["testing"] : [])))
}));
const root = path.join(__dirname, "..");
fs.writeFileSync(path.join(root, "src", "mcp", "pi-tools.json"), JSON.stringify(definitions, null, 2) + "\n");
// Code-point sorted, matching the server's advertised listing the snapshot is compared against.
fs.writeFileSync(
    path.join(root, "test", "fixtures", "tool-schema.snapshot.json"),
    JSON.stringify(serializeToolDefinitions(TOOLS).sort((a, b) => (a.name < b.name ? -1 : 1)), null, 2) + "\n"
);
