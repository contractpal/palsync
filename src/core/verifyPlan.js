"use strict";
// One answer to "what does this change need?": classify a set of changed workspace paths and run
// the verification policy's decision table. Deterministic local facts only — the un-pushed paths,
// pal.json, and the same structural impact data pal_impact returns. No server, no model.
//
// Shared by `palsync verify` (CLI) and pal_push's "Verify next" line, so the agent and the CLI
// never disagree about which runtime steps a change needs.
const fs = require("fs");
const path = require("path");
const policy = require("./policy");
const { buildImpactSnapshot } = require("./validate/snapshot");
const { buildStructuralImpact, resolveImpactTarget } = require("./impactContext");

function readManifest(dir) {
    try { return JSON.parse(fs.readFileSync(path.join(dir, "pal.json"), "utf8")); }
    catch (e) { return null; }
}

// Highest dependent count across the touched markup files. Unknown (null) when nothing touched is
// markup — the caller must not read "0 dependents" out of "we did not look".
function markupDependents(dir, record, paths) {
    const markup = paths.filter(p => /^(pages|fragments)\//.test(p));
    if (!markup.length) return null;
    let snapshot;
    try { snapshot = buildImpactSnapshot(dir); } catch (e) { return null; }
    const analysis = buildStructuralImpact(snapshot, record);
    let max = 0;
    for (const target of markup) {
        const resolved = resolveImpactTarget(analysis, target);
        if (resolved && Array.isArray(resolved.directDependents)) {
            max = Math.max(max, resolved.directDependents.length);
        }
    }
    return max;
}

// paths — workspace-relative files the change touches (changed, added, deleted)
// manifestOnly — pal.json changed with no added file explaining it (see core/localDrift)
function changePlan(dir, record, paths, { manifestOnly = false, current = policy.resolve() } = {}) {
    const change = policy.classifyChange({
        paths,
        dependents: markupDependents(dir, record, paths),
        manifest: readManifest(dir),
        datasetChange: paths.some(p => p.startsWith("datasets/")),
        manifestChange: !!manifestOnly
    });
    const plan = policy.plan({
        verification: current.verification,
        build: current.build,
        risk: change.level,
        surface: change.surface,
        behavior: change.behavior,
        hasBaseline: fs.existsSync(path.join(dir, "baseline", "baseline.json"))
    });
    return { current, change, plan };
}

module.exports = { changePlan, markupDependents, readManifest };
