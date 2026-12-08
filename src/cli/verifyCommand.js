"use strict";
// `palsync verify` — offline. Answers "what is PalSync going to check for this change, and what is
// it going to skip?" from deterministic local facts: the un-pushed diff, pal.json, and the same
// structural impact data pal_impact returns. No server, no model, no browser.
const policy = require("../core/policy");
const palsyncfile = require("../core/palsyncfile");
const { diffWorkspace } = require("../core/localDrift");
const { changePlan, markupDependents } = require("../core/verifyPlan");

async function describe(dir) {
    let record = null;
    try { record = await palsyncfile.read(dir); } catch (e) { /* not a set-up workspace */ }
    const diff = record ? diffWorkspace(record, dir) : {
        changed: [], added: [], deleted: [], manifestChanged: false, manifestOnly: false
    };
    const paths = [...(diff.changed || []), ...(diff.added || []), ...(diff.deleted || [])].sort();
    const current = policy.resolve();

    if (!paths.length && !diff.manifestChanged) {
        return policy.summaryLine(current) + "\nNo local changes to check yet.";
    }

    const { change, plan } = changePlan(dir, record, paths, {
        manifestOnly: !!diff.manifestOnly,
        current
    });

    return [
        policy.formatPlan({ risk: change.level, reasons: change.reasons, plan }, current),
        "",
        "Changed: " + paths.concat(diff.manifestChanged ? ["pal.json"] : []).join(", ")
    ].join("\n");
}

module.exports = { describe, markupDependents };
