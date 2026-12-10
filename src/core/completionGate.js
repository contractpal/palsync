"use strict";
// Offline completion state machine. It decides only whether lifecycle completion enforcement
// applies and whether its deterministic evidence is satisfied; it performs no writes or I/O beyond
// reading workspace files through spec/reviewCheck/localDrift.
//
// One mode: spec.json. Completion requires passing, script-tagged pal_exercise evidence for the
// CURRENT pushed version. A workspace without spec.json is not under completion enforcement —
// unless it holds an approved GOAL.md, which blocks once with NEEDS_MIGRATION until migrated.
const fs = require("fs");
const path = require("path");
const policy = require("./policy");
// spec/reviewCheck load ~30 ms of modules. The Stop hook calls checkWorkspace in every project,
// and most have no spec.json, so load them only when a spec.json (or an approved GOAL.md) exists.
const lazy = {
    get spec() { return require("./spec"); },
    get goal() { return require("./goal"); },
    get reviewCheck() { return require("./reviewCheck"); },
    get localDrift() { return require("./localDrift"); },
    get usage() { return require("./usage"); }
};

function result(state, allow, completionPassed, message, extra = {}) {
    return Object.assign({ state, code: state, allow, completionPassed, message }, extra);
}

function readRecord(workspaceDir) {
    try { return JSON.parse(fs.readFileSync(path.join(workspaceDir, require("./palsyncfile").FILENAME), "utf8")); }
    catch (e) { return null; }
}

// Review is a user preference, not a lifecycle law. Only `auto` makes an independent review part
// of completion; under `off`/`ask` the work is complete when the work is done, and a stale
// REVIEW.md from an earlier build is not even read (it used to trap unrelated sessions).
// `allDone` and `complete` are the mode-specific sentences; the review semantics stay identical.
function completeWithReview(workspaceDir, reviewMode, extra, { allDone, complete }) {
    if (reviewMode !== "auto") {
        return result("COMPLETE", true, true,
            complete + " Final review: not run because your preference is " +
            policy.REVIEW_LABEL[reviewMode] + "." +
            (reviewMode === "ask" ? " Offer to run pal-review; the user decides." : ""),
            Object.assign({ reviewMode }, extra));
    }
    const reviewState = lazy.reviewCheck.checkWorkspace(workspaceDir);
    if (!reviewState.ok || reviewState.verdict !== "PASS") {
        // Scope-aware on purpose. The bare imperative this replaced ("Run pal-review, then ... again")
        // was read as an order by a session that had been asked to do something else entirely, and it
        // started an unrequested review of a stale build. A gate must say what is unmet and what
        // satisfies it; it must not conscript whatever session happens to end its turn in the workspace.
        return result("REVIEW_FAILED", false, false,
            allDone + ", and your review preference is Automatic: a fresh pal-review recording " +
            "REVIEW.md result: PASS is required before this build can be called complete. " +
            "If finishing this build IS your current task, run pal-review, then `palsync completion check` " +
            "again. If it is not — you were asked to do something else, or you need an owner decision — " +
            "report this blocker and stop. Do not start a review on your own initiative.",
            Object.assign({ reviewMode, review: reviewState, reviewOutput: lazy.reviewCheck.formatReviewCheck(reviewState) }, extra));
    }
    return result("COMPLETE", true, true, complete + " Independent review PASS is current.",
        Object.assign({ reviewMode, review: reviewState }, extra));
}

function checkSpec(workspaceDir, parsed, reviewMode) {
    // A draft spec must never block Stop over lint/script errors; lint surfaces them. Only an
    // approved spec keeps MALFORMED_SPEC. A raw status is checked before !ok for this reason.
    if (parsed.raw && parsed.raw.status === "draft") {
        return result("NOT_APPLICABLE", true, false,
            "spec.json is not approved yet; the interview is in progress.");
    }
    if (!parsed.ok) {
        return result("MALFORMED_SPEC", false, false,
            "spec.json is malformed: " + (parsed.error || "it could not be parsed"));
    }
    if (parsed.status !== "approved") {
        return result("NOT_APPLICABLE", true, false,
            "spec.json is not approved yet; the interview is in progress.");
    }
    if (!parsed.checks.length) {
        return result("MALFORMED_SPEC", false, false,
            "spec.json has no acceptance checks; spec mode cannot verify completion.");
    }
    const invalid = parsed.checks.filter(check => check.scriptError);
    if (invalid.length) {
        return result("MALFORMED_SPEC", false, false,
            "spec.json acceptance-check script(s) are invalid: " +
            invalid.map(check => check.id + " (" + check.scriptError + ")").join(", ") + ".");
    }
    const chunks = (parsed.chunks || []).map(chunk => ({ id: chunk.id, title: chunk.title }));
    // Evidence is keyed to record.localHash, which changes only on push/pull. A local edit after a
    // passing check leaves that hash untouched, so without this comparison the gate would report
    // COMPLETE for a workspace that no longer matches the pushed version. Reuse the same drift
    // check reviewCheck uses (localDrift): it compares the workspace with the push/pull baseline.
    // A root-level spec.json edit is not server-tracked (workspaceHash scope), so it never trips this.
    const record = readRecord(workspaceDir);
    const drift = lazy.localDrift.diffWorkspace(record, workspaceDir);
    if (drift.dirty) {
        return result("UNPUSHED_CHANGES", false, false,
            "Local edits are not pushed. Push, then re-run the checks.", { localDrift: drift, chunks });
    }
    const checks = lazy.spec.checkEvidence(parsed, record, lazy.usage.readToolEvidence(workspaceDir));
    const unverified = checks.filter(check => check.scripted && !check.verified && !check.blocked);
    if (unverified.length) {
        return result("UNVERIFIED_CHECKS", false, false,
            "spec.json acceptance checks are not verified against the current pushed version: " +
            unverified.map(check => check.id + " (run pal_exercise {\"check\":\"" + check.id + "\"})").join(", ") +
            ". If finishing this spec IS your current task: a failing check goes back to the builder, and a " +
            "check that cannot pass after real attempts goes in spec.json \"blockers\" with the reason and " +
            "what was tried. If it is not (a later push made the evidence stale while you did other work), " +
            "report that these checks need a re-run and stop; do not start a spec build on your own initiative.",
            { checks, chunks });
    }
    const blocked = checks.filter(check => check.blocked);
    if (blocked.length) {
        return result("BLOCKED_HANDOFF", true, false,
            "All script-verified spec checks pass or are blocked; terminal blocked/human handoff recorded for: " +
            blocked.map(check => check.id).join(", ") + ".",
            { checks, chunks });
    }
    // Review-only checks have no script, so the gate proved only the scripted ones;
    // formatCompletion lists them per chunk as verify-by-review.
    const hasReviewOnly = checks.some(check => !check.scripted);
    // With no scripted check, COMPLETE would rest on no evidence at all. Only an independent review
    // can prove such a spec, so off/ask report REVIEW_ONLY (never COMPLETE) without blocking Stop.
    if (reviewMode !== "auto" && !checks.some(check => check.scripted)) {
        return result("REVIEW_ONLY", true, false,
            "No acceptance check has a script, so no tool proved any check. Only a review can judge " +
            "them: offer pal-review; the user decides. Do not report this build as complete without it.",
            { reviewMode, checks, chunks });
    }
    return completeWithReview(workspaceDir, reviewMode, { checks, chunks }, {
        allDone: "All script-verified spec checks pass",
        complete: hasReviewOnly
            ? "All scripted acceptance checks are verified."
            : "All spec acceptance checks are verified."
    });
}

// Same answer as spec.readSpec() returning null (ENOENT only); any other error falls through to readSpec.
function specFileMissing(workspaceDir) {
    try { fs.statSync(path.join(workspaceDir, "spec.json")); return false; }
    catch (e) { return Boolean(e && e.code === "ENOENT"); }
}

function goalFileMissing(workspaceDir) {
    try { fs.statSync(path.join(workspaceDir, "GOAL.md")); return false; }
    catch (e) { return Boolean(e && e.code === "ENOENT"); }
}

function missingSpecResult(workspaceDir) {
    // Approved GOAL.md without spec.json: spec.json wins when both exist, so this probe runs
    // only in its absence — and a draft GOAL.md never gated anything, so it stays NOT_APPLICABLE.
    if (!goalFileMissing(workspaceDir)) {
        const parsedGoal = lazy.goal.readGoal(workspaceDir);
        if (parsedGoal && parsedGoal.status === "approved") {
            // Scope-aware like REVIEW_FAILED: a live session asked a plain question, got this
            // block, migrated unasked, and never answered the user.
            return result("NEEDS_MIGRATION", false, false,
                "GOAL.md is approved but there is no spec.json, so completion cannot be checked. " +
                "If building this pal's goal IS your current task, run `palsync spec migrate`, " +
                "commit spec.json, then re-run `palsync completion check`. If it is not, answer the " +
                "user's request, tell them in one line that GOAL.md needs `palsync spec migrate`, and " +
                "stop. Do not migrate on your own initiative.");
        }
    }
    return result("NOT_APPLICABLE", true, false,
        "No spec.json; completion enforcement does not apply.");
}

function checkWorkspace(workspaceDir, { review } = {}) {
    const reviewMode = policy.normalize(review, policy.REVIEW_MODES) || policy.resolve().review;
    if (specFileMissing(workspaceDir)) {
        return missingSpecResult(workspaceDir);
    }
    let specText = null;
    try { specText = fs.readFileSync(path.join(workspaceDir, lazy.spec.SPEC_FILE), "utf8"); }
    catch (e) { specText = null; }
    if (specText === null) {
        // File vanished between stat and read; fall through to the migration/absence path.
        return missingSpecResult(workspaceDir);
    }
    if (!lazy.spec.isPalSyncSpec(specText)) {
        // Not our spec.json (e.g. an OpenAPI document) and no .palsync.json record: not a
        // PalSync workspace for gate purposes. A .palsync.json record means this spec.json
        // is ours even when unrecognized, so it keeps MALFORMED_SPEC below.
        if (!readRecord(workspaceDir)) {
            return missingSpecResult(workspaceDir);
        }
    }
    const parsed = lazy.spec.parseSpec(specText);
    if (!parsed) return missingSpecResult(workspaceDir);
    return checkSpec(workspaceDir, parsed, reviewMode);
}

function formatCompletion(value) {
    const heading = value.state === "COMPLETE" ? "COMPLETE"
        : value.state === "BLOCKED_HANDOFF" ? "BLOCKED HANDOFF"
        : value.state === "NOT_APPLICABLE" ? "WORK IN PROGRESS"
        : value.state === "REVIEW_ONLY" ? "NOT PROVEN"
        : "FAIL";
    const lines = ["palsync completion check — " + heading, "state: " + value.state, value.message];
    if (value.state === "COMPLETE" && value.reviewMode === "ask") {
        lines.push("Ask the user: run a final review, or finish?");
    }
    if (Array.isArray(value.checks) && value.checks.length) {
        const titles = new Map((value.chunks || []).map(chunk => [chunk.id, chunk.title]));
        const chunkIds = [];
        for (const check of value.checks) {
            const chunkId = check.chunkId || null;
            if (!chunkIds.includes(chunkId)) chunkIds.push(chunkId);
        }
        for (const chunkId of chunkIds) {
            const title = titles.get(chunkId);
            lines.push((chunkId || "checks") + (title ? " — " + title : ""));
            for (const check of value.checks.filter(entry => (entry.chunkId || null) === chunkId)) {
                const status = check.verified ? "verified"
                    : check.blocked ? "blocked" + (check.reason ? " (" + check.reason + ")" : "")
                    : !check.scripted ? "verify by review"
                    : "unverified";
                lines.push("  " + check.id + ": " + status);
            }
        }
    }
    if (value.reviewOutput) lines.push(value.reviewOutput);
    return lines.join("\n");
}

module.exports = { checkWorkspace, formatCompletion };
