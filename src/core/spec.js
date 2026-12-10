"use strict";
// spec.json: the user-approved contract for goal-driven builds, replacing GOAL.md. Chunks hold
// acceptance checks; a check verifies only with pal_exercise evidence for the CURRENT pushed
// version carrying its exact script digest (same digest as GOAL.md scripts, so evidence stays
// valid after migration). This module only parses/lints; the completion gate applies the gate.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { stableStringify } = require("./stableStringify");
const { validateSteps, validateInitial, lintSteps } = require("./exercise");
const { readToolEvidence, filterToolEvidence } = require("./usage");

const SPEC_FILE = "spec.json";
const CHECK_ID = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const SCRIPT_KEYS = new Set(["steps", "workflow", "initial", "viewport", "browser"]);
const SCRIPT_WORKFLOWS = ["console", "web", "transaction"];
const SCRIPT_VIEWPORTS = ["desktop", "mobile"];
const TOP_LEVEL_KEYS = new Set(["version", "status", "outcome", "approvedRisks", "contracts",
    "constraints", "nonGoals", "chunks", "blockers", "notes"]);
const STRING_ARRAY_KEYS = ["approvedRisks", "contracts", "constraints", "nonGoals", "notes"];

function digestScript(script) {
    return crypto.createHash("sha256").update(stableStringify(script)).digest("hex");
}

// One script validation for both surfaces: GOAL.md fences (raw JSON text) and spec.json checks
// (already-parsed objects) must agree byte-for-byte, digests included.
function validateScriptValue(value) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return { script: null, scriptError: "the script must be a JSON object with steps" };
    }
    const unknown = Object.keys(value).filter(key => !SCRIPT_KEYS.has(key));
    if (unknown.length) return { script: null, scriptError: "unknown key(s): " + unknown.join(", ") };
    if (!Array.isArray(value.steps) || value.steps.length === 0) {
        return { script: null, scriptError: "steps must be a non-empty array" };
    }
    const problems = validateSteps(value.steps).concat(validateInitial(value.initial, value.steps));
    if (value.workflow !== undefined && !SCRIPT_WORKFLOWS.includes(value.workflow)) {
        problems.push("workflow must be console, web, or transaction");
    }
    if (value.viewport !== undefined && !SCRIPT_VIEWPORTS.includes(value.viewport)) {
        problems.push("viewport must be desktop or mobile");
    }
    if (value.browser !== undefined && typeof value.browser !== "boolean") {
        problems.push("browser must be true or false");
    }
    if (problems.length) return { script: null, scriptError: problems.join("; ") };
    return { script: value, scriptError: null, scriptDigest: digestScript(value) };
}

function parseScript(raw) {
    let value;
    try { value = JSON.parse(raw); }
    catch (e) { return { script: null, scriptError: "invalid JSON: " + (e && e.message ? e.message : e) }; }
    return validateScriptValue(value);
}

function fmtId(value) {
    if (typeof value === "string") return "\"" + value + "\"";
    try {
        const encoded = JSON.stringify(value);
        return encoded === undefined ? String(value) : encoded;
    } catch (e) { return String(value); }
}

function isObject(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

function normalizeErrorEntries(errors) {
    return (errors || []).map(error => typeof error === "string" ? { message: error, code: null } : error);
}

function emptyParsed(errors, warnings, raw) {
    const errorDetails = normalizeErrorEntries(errors);
    const messages = errorDetails.map(entry => entry.message);
    const parsed = { ok: messages.length === 0, errors: messages, errorDetails, warnings, status: null, outcome: null,
        approvedRisks: [], contracts: [], constraints: [], nonGoals: [], notes: [],
        chunks: [], checks: [], blockers: [], raw: raw === undefined ? null : raw };
    if (messages.length) parsed.error = messages.join(" ");
    return parsed;
}

function parseSpec(text) {
    const errorDetails = [];
    const errors = [];
    function pushError(message, code) {
        const detail = { message, code: code || null };
        errorDetails.push(detail);
        errors.push(message);
        return detail;
    }
    const warnings = [];
    let raw;
    try { raw = JSON.parse(String(text == null ? "" : text)); }
    catch (e) {
        pushError("invalid JSON: " + (e && e.message ? e.message : e));
        return emptyParsed(errors, warnings, null);
    }
    if (!isObject(raw)) {
        pushError("spec.json must be a JSON object.");
        return emptyParsed(errors, warnings, raw);
    }

    const unknownKeys = Object.keys(raw).filter(key => !TOP_LEVEL_KEYS.has(key));
    if (unknownKeys.length) warnings.push("unknown top-level key(s): " + unknownKeys.join(", "));

    if (raw.version !== 1) pushError("version must be 1.");

    let status = null;
    if (raw.status === "draft" || raw.status === "approved") status = raw.status;
    else pushError("status must be \"draft\" or \"approved\".");
    if (status === "draft") {
        warnings.push("status is draft; approval is required before the build can complete.");
    }

    const outcome = typeof raw.outcome === "string" ? raw.outcome : null;
    if (!outcome || !outcome.trim()) pushError("outcome must be a non-empty string.");

    const stringArrays = {};
    for (const key of STRING_ARRAY_KEYS) {
        const value = raw[key];
        if (value === undefined) stringArrays[key] = [];
        else if (!Array.isArray(value) || value.some(entry => typeof entry !== "string")) {
            pushError(key + " must be an array of strings.");
            stringArrays[key] = Array.isArray(value) ? value.filter(entry => typeof entry === "string") : [];
        } else stringArrays[key] = value.slice();
    }

    if (!Array.isArray(raw.chunks) || raw.chunks.length === 0) {
        pushError("chunks must be a non-empty array.");
    }

    const seenIds = new Set();
    const chunkIds = new Set();
    const checkIds = new Set();
    const chunks = [];
    const checks = [];
    if (Array.isArray(raw.chunks)) {
        raw.chunks.forEach((chunk, index) => {
            if (!isObject(chunk)) {
                pushError("chunk at index " + index + " must be an object.");
                return;
            }
            const chunkId = typeof chunk.id === "string" ? chunk.id : null;
            const chunkRef = "chunk " + fmtId(chunk.id);
            if (typeof chunk.id !== "string" || !CHECK_ID.test(chunk.id)) {
                pushError(chunkRef + " at index " + index + " has an invalid id.");
            }
            if (chunkId) {
                if (seenIds.has(chunkId)) pushError("duplicate id \"" + chunkId + "\" across chunks and checks.");
                else seenIds.add(chunkId);
                chunkIds.add(chunkId);
            }
            if (typeof chunk.title !== "string" || !chunk.title.trim()) {
                pushError(chunkRef + " must have a non-empty title.");
            }
            let dependsOn = [];
            if (!Array.isArray(chunk.dependsOn)) {
                pushError(chunkRef + " dependsOn must be an array of chunk ids.");
            } else {
                for (const dep of chunk.dependsOn) {
                    if (typeof dep !== "string" || !dep) {
                        pushError(chunkRef + " dependsOn entries must be non-empty chunk ids.");
                    } else if (dep === chunk.id) {
                        pushError(chunkRef + " depends on itself.");
                    } else dependsOn.push(dep);
                }
            }
            const chunkChecks = [];
            if (!Array.isArray(chunk.checks) || chunk.checks.length === 0) {
                pushError(chunkRef + " must have at least one check.");
            } else {
                if (chunk.checks.length > 5) {
                    warnings.push(chunkRef + " has " + chunk.checks.length +
                        " checks; keep chunks to 5 checks or fewer.");
                }
                chunk.checks.forEach((check, checkIndex) => {
                    if (!isObject(check)) {
                        pushError("check at index " + checkIndex + " in " + chunkRef + " must be an object.");
                        return;
                    }
                    const checkId = typeof check.id === "string" ? check.id : null;
                    if (typeof check.id !== "string" || !CHECK_ID.test(check.id)) {
                        pushError("check at index " + checkIndex + " in " + chunkRef +
                            " has an invalid id " + fmtId(check.id) + ".");
                    }
                    if (checkId) {
                        if (seenIds.has(checkId)) {
                            pushError("duplicate id \"" + checkId + "\" across chunks and checks.");
                        } else seenIds.add(checkId);
                        checkIds.add(checkId);
                    }
                    if (typeof check.sentence !== "string" || !check.sentence.trim()) {
                        pushError("check " + fmtId(check.id) + " must have a non-empty sentence.");
                    }
                    let script = null;
                    let scriptError = null;
                    let scriptDigest = null;
                    if (check.script !== undefined) {
                        const validated = validateScriptValue(check.script);
                        script = validated.script;
                        scriptError = validated.scriptError;
                        scriptDigest = validated.scriptDigest || null;
                        if (scriptError) {
                            pushError("check " + fmtId(check.id) + " has an invalid script: " + scriptError, "script");
                        }
                    }
                    const normalized = {
                        id: checkId,
                        sentence: typeof check.sentence === "string" ? check.sentence : "",
                        script, scriptError, scriptDigest,
                        chunkId
                    };
                    chunkChecks.push(normalized);
                    checks.push(normalized);
                });
            }
            chunks.push({
                id: chunkId,
                title: typeof chunk.title === "string" ? chunk.title : "",
                dependsOn,
                checks: chunkChecks
            });
        });
    }

    for (const chunk of chunks) {
        if (!chunk.id) continue;
        for (const dep of chunk.dependsOn) {
            if (!chunkIds.has(dep)) {
                pushError("chunk \"" + chunk.id + "\" dependsOn references unknown chunk \"" + dep + "\".");
            }
        }
    }

    // dependsOn cycles: iterative DFS over chunk ids; report each gray-node cycle once.
    const depsById = new Map(chunks.filter(chunk => chunk.id).map(chunk => [chunk.id, chunk.dependsOn]));
    const color = new Map();
    const reportedCycles = new Set();
    function visitFrom(rootId) {
        const stack = [{ id: rootId, deps: depsById.get(rootId) || [], next: 0 }];
        color.set(rootId, "gray");
        while (stack.length) {
            const frame = stack[stack.length - 1];
            if (frame.next >= frame.deps.length) {
                color.set(frame.id, "black");
                stack.pop();
                continue;
            }
            const dep = frame.deps[frame.next++];
            if (!depsById.has(dep)) continue;
            if (color.get(dep) === "gray") {
                if (!reportedCycles.has(dep)) {
                    reportedCycles.add(dep);
                    pushError("dependsOn has a cycle involving chunk \"" + dep + "\".");
                }
            } else if (!color.get(dep)) {
                color.set(dep, "gray");
                stack.push({ id: dep, deps: depsById.get(dep) || [], next: 0 });
            }
        }
    }
    for (const id of depsById.keys()) if (!color.get(id)) visitFrom(id);

    const blockers = [];
    if (raw.blockers !== undefined && !Array.isArray(raw.blockers)) {
        pushError("blockers must be an array.");
    } else if (Array.isArray(raw.blockers)) {
        raw.blockers.forEach((blocker, index) => {
            if (!isObject(blocker)) {
                pushError("blocker at index " + index + " must be an object.");
                return;
            }
            let valid = true;
            if (typeof blocker.check !== "string" || !checkIds.has(blocker.check)) {
                pushError("blocker at index " + index + " references unknown check " + fmtId(blocker.check) + ".");
                valid = false;
            }
            if (typeof blocker.reason !== "string" || !blocker.reason.trim() ||
                typeof blocker.tried !== "string" || !blocker.tried.trim()) {
                pushError("blocker for check " + fmtId(blocker.check) +
                    " needs a non-empty reason and tried text.");
                valid = false;
            }
            if (valid) blockers.push({ check: blocker.check, reason: blocker.reason, tried: blocker.tried });
        });
    }

    if (checks.length && !checks.some(check => check.script)) {
        warnings.push("no check is script-verified; the completion gate cannot verify anything");
    }

    const parsed = {
        ok: errors.length === 0, errors, errorDetails, warnings, status, outcome,
        approvedRisks: stringArrays.approvedRisks,
        contracts: stringArrays.contracts,
        constraints: stringArrays.constraints,
        nonGoals: stringArrays.nonGoals,
        notes: stringArrays.notes,
        chunks, checks, blockers, raw
    };
    if (errors.length) parsed.error = errors.join(" ");
    return parsed;
}

// A spec.json is ours only when it parses with version 1 and an array chunks. Other root
// spec.json files (OpenAPI etc.) are not PalSync markers and must not activate the gate.
function isPalSyncSpec(text) {
    try {
        const raw = JSON.parse(String(text == null ? "" : text));
        return !!raw && typeof raw === "object" && !Array.isArray(raw) && raw.version === 1 && Array.isArray(raw.chunks);
    } catch (e) { return false; }
}

function readSpec(workspaceDir) {
    const file = path.join(workspaceDir, SPEC_FILE);
    let text;
    try { text = fs.readFileSync(file, "utf8"); }
    catch (e) {
        if (e && e.code === "ENOENT") return null;
        const message = "Cannot read " + SPEC_FILE + ": " + (e && e.message ? e.message : e);
        return Object.assign(emptyParsed([message], [], null), { path: file });
    }
    return Object.assign(parseSpec(text), { path: file });
}

function blockerMapOf(parsed) {
    const map = {};
    if (!parsed) return map;
    if (Array.isArray(parsed.blockers)) {
        for (const blocker of parsed.blockers) {
            if (blocker && typeof blocker.check === "string") map[blocker.check] = blocker;
        }
    } else if (parsed.blockers && typeof parsed.blockers === "object") {
        for (const id of Object.keys(parsed.blockers)) map[id] = parsed.blockers[id];
    }
    return map;
}

// Per-check completion state. A scripted check verifies only when a successful pal_exercise row
// for the CURRENT pushed source carries its exact script digest; an explicitly blocked check
// hands off instead of verifying. A still-unverified check whose chunk transitively depends on a
// chunk with a blocked check is itself blocked ("depends on <chunkId>", the nearest blocked
// ancestor); a verified check is never marked blocked that way.
function checkEvidence(parsed, record, evidence) {
    if (!parsed || !Array.isArray(parsed.checks)) return [];
    const entries = filterToolEvidence(Array.isArray(evidence) ? evidence : [], "pal_exercise",
        record && record.palGuid, record && record.lastModifiedDate, record && record.localHash);
    const blockers = blockerMapOf(parsed);
    const depsById = new Map();
    if (Array.isArray(parsed.chunks)) {
        for (const chunk of parsed.chunks) {
            if (chunk && typeof chunk.id === "string" && Array.isArray(chunk.dependsOn)) {
                depsById.set(chunk.id, chunk.dependsOn.filter(dep => typeof dep === "string"));
            }
        }
    }
    const blockedChunkIds = new Set();
    for (const check of parsed.checks) {
        if (Object.prototype.hasOwnProperty.call(blockers, check.id) && check.chunkId) {
            blockedChunkIds.add(check.chunkId);
        }
    }
    function nearestBlockedAncestor(chunkId) {
        if (!chunkId || !depsById.has(chunkId)) return null;
        const visited = new Set([chunkId]);
        const queue = (depsById.get(chunkId) || []).slice();
        for (let head = 0; head < queue.length; head++) {
            const dep = queue[head];
            if (visited.has(dep)) continue;
            visited.add(dep);
            if (blockedChunkIds.has(dep)) return dep;
            for (const next of depsById.get(dep) || []) queue.push(next);
        }
        return null;
    }
    return parsed.checks.map(check => {
        const scripted = !!check.script;
        const explicit = Object.prototype.hasOwnProperty.call(blockers, check.id);
        const verified = scripted && !explicit &&
            entries.some(entry => entry.check === check.id && entry.scriptDigest === check.scriptDigest);
        let blocked = explicit;
        let reason = explicit ? (blockers[check.id] && blockers[check.id].reason) || null : null;
        if (!blocked && !verified) {
            const ancestor = nearestBlockedAncestor(check.chunkId);
            if (ancestor) {
                blocked = true;
                reason = "depends on " + ancestor;
            }
        }
        return { id: check.id, chunkId: check.chunkId || null, scripted, verified, blocked, reason };
    });
}

function findingCheck(message) {
    const match = String(message).match(/check "([^"]+)"/);
    return match ? match[1] : null;
}

function lintSpec(text) {
    const parsed = parseSpec(text);
    const findings = [];
    const errorDetails = parsed.errorDetails && parsed.errorDetails.length === parsed.errors.length
        ? parsed.errorDetails
        : parsed.errors.map(message => ({ message, code: null }));
    for (const detail of errorDetails) {
        // Script errors carry their check id below, like lintGoal; do not double-report them.
        // Matched on the structured code, never on message text.
        if (detail.code === "script") continue;
        findings.push({ severity: "error", check: findingCheck(detail.message), message: detail.message });
    }
    for (const check of parsed.checks) {
        if (!check.scriptError) continue;
        findings.push({ severity: "error", check: check.id, message: "invalid exercise script: " + check.scriptError });
    }
    for (const warning of parsed.warnings) {
        findings.push({ severity: "warn", check: findingCheck(warning), message: warning });
    }
    for (const check of parsed.checks) {
        if (!check.script) continue;
        const lint = lintSteps(check.script.steps);
        for (const error of lint.errors) findings.push({ severity: "error", check: check.id, message: error });
        for (const warning of lint.warnings) findings.push({ severity: "warn", check: check.id, message: warning });
    }
    return findings;
}

function formatSpecLint(findings) {
    const errors = findings.filter(finding => finding.severity === "error").length;
    const warnings = findings.filter(finding => finding.severity === "warn").length;
    const lines = ["SPEC LINT: " + errors + " error, " + warnings + " warn" + (findings.length ? "." : " — clean.")];
    for (const finding of findings) {
        lines.push("[" + finding.severity + "] " + (finding.check || SPEC_FILE) + ": " + finding.message);
    }
    return lines.join("\n");
}

module.exports = { SPEC_FILE, CHECK_ID, parseSpec, parseScript, readSpec, isPalSyncSpec, checkEvidence,
    lintSpec, formatSpecLint, digestScript };
