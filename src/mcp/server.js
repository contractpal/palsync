"use strict";
// The palsync MCP server: registers the palsync tools (from TOOLS) and serves them over stdio. Tool handlers
// resolve their ctx lazily via getCtx() so the server can be constructed (and its tools listed)
// without yet logging in / acquiring a lock — keeping tool registration side-effect-free.
//
// LIFETIME CONTRACT: this process lives exactly as long as its client (Claude Code / Codex)
// keeps the stdio pipe open. Nothing internal — idle timers, lock releases, failed tool calls,
// network blips — is allowed to exit the process. Idle releases only the LOCK (lockLife.js);
// the next tool call re-acquires it. The only exits are: client closed the pipe (clean 0),
// exit signals (clean 0 after lock release), and uncaughtException (1 — state may be corrupt).
const { McpServer } = require("@modelcontextprotocol/sdk/server/mcp.js");
const { StdioServerTransport } = require("@modelcontextprotocol/sdk/server/stdio.js");
const { TOOLS, ensureFreshStart } = require("./tools");
const { audithelmTools } = require("./audithelmTools");
const { buildContext } = require("./context");
const usage = require("../core/usage");
const lintCache = require("../core/lintCache");
const { stableStringify } = require("../core/stableStringify");
const { serializeToolDefinitions } = require("./toolSchema");
const { ListToolsRequestSchema } = require("@modelcontextprotocol/sdk/types.js");
const pkg = require("../../package.json");
const SERVER_INSTRUCTIONS = "PalSync runtime tools act on the LAST PUSHED server version. Push local changes with pal_push before runtime tests, previews, screenshots, fetches, exercises, tunnels, or SEO audits.";
// The server never gates tools: every TOOLS entry is registered and listed unconditionally.
// Prompt-side activation belongs to the harness (Pi's native extension calls pi.setActiveTools),
// and a server-side profile would only duplicate that gate and reject the tools it activated.
function byToolName(a, b) {
    // Code-point order, NOT localeCompare — locale/ICU dependent, wrong for a determinism patch.
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

// All server diagnostics go to stderr with a consistent prefix. The agent talks over stdio
// (stdin/stdout); stderr is the ONLY safe channel for logs, and it must be LOUD — a silent
// failure is what made the original disconnect undiagnosable. The write itself is guarded:
// if stderr is gone (parent died), logging must not become a second crash.
function logErr(msg) { try { process.stderr.write("[palsync-mcp] " + msg + "\n"); } catch (e) { /* stderr gone */ } }
function stackOf(err) { return err && err.stack ? err.stack : String(err); }

// How long a "not configured" AuditHelm check is reused before the keychain is read again.
const AUDITHELM_RECHECK_MS = 5000;

// audithelmOptions go to audithelmConfig (keychain/resolvePassword injection in tests).
// now is an injectable clock (ms) for the AuditHelm re-check TTL.
function createServer(getCtx, workspaceDir, { env = process.env, audithelmOptions = {}, now = Date.now } = {}) {
    // In-memory only: a first stats call is a real zero for this MCP process, never prior PID data.
    usage.initializeUsageTally(workspaceDir);
    // Pi's MCP adapter lists tools but does not surface initialize-result instructions to the model,
    // so server instructions are additive: tool descriptions repeat any rule the model needs.
    const server = new McpServer(
        { name: "palsync", version: pkg.version },
        { instructions: SERVER_INSTRUCTIONS }
    );
    // tools/list is served in code-point name order (see the handler below). Sort a COPY — never
    // mutate the exported TOOLS order (tests/tools import it).
    // AuditHelm tools join only when AuditHelm is configured, so other sessions pay no tool bytes.
    // When they are absent at startup, every tool call re-checks the config; the first time it is
    // present they are registered once on the live server (the SDK sends tools/list_changed).
    const audithelmOpts = Object.assign({ workspaceDir }, audithelmOptions);
    const startupAudithelm = audithelmTools(env, audithelmOpts);
    let audithelmRegistered = startupAudithelm.length > 0;
    // The "not configured" result is memoized for AUDITHELM_RECHECK_MS, so an unconfigured server
    // does not read the keychain on every tool call; a mid-session login shows up after the TTL.
    let audithelmCheckedAt = audithelmRegistered ? null : now();
    const pending = TOOLS.concat(startupAudithelm).map(t => ({ name: t.name, tool: t }));
    pending.sort(byToolName);
    let definitions = [];
    function refreshAudithelm() {
        if (audithelmRegistered) return;
        if (audithelmCheckedAt !== null && now() - audithelmCheckedAt < AUDITHELM_RECHECK_MS) return;
        audithelmCheckedAt = now();
        let added;
        try { added = audithelmTools(env, audithelmOpts); } catch (err) { return; }
        if (!added.length) return;
        // A tool already listed (from an earlier partial registration) is never registered twice.
        const listed = new Set(pending.map(entry => entry.name));
        const fresh = added.filter(t => !listed.has(t.name));
        try {
            for (const t of fresh) {
                registerOne(t);
                pending.push({ name: t.name, tool: t });
            }
        } finally {
            pending.sort(byToolName);
            definitions = serializeToolDefinitions(pending.map(entry => entry.tool));
        }
        // Only after every tool registered: a failure part way leaves the flag false, so the next
        // re-check (after the TTL) adds the remaining tools.
        audithelmRegistered = true;
        logErr("AuditHelm is now configured — registered " + fresh.length + " audithelm_* tools");
    }
    const withAudithelmRecheck = handler => async (args, extra) => {
        try {
            return await handler(args, extra);
        } finally {
            try { refreshAudithelm(); } catch (err) { logErr("AuditHelm tool registration failed: " + stackOf(err)); }
        }
    };
    function registerOne(t) {
        server.registerTool(
            t.name,
            { description: t.description, inputSchema: t.inputShape, annotations: t.annotations, title: t.title },
            withAudithelmRecheck(async (args, extra) => {
                const started = process.hrtime.bigint();
                const cacheBefore = lintCache.readStats(workspaceDir);
                // Belt-and-suspenders: the MCP SDK already wraps handlers, but we catch here too so
                // every tool failure is LOGGED with its tool name + full stack (the SDK swallows the
                // stack into a terse result), and the agent still gets a clean error result.
                try {
                    // needsCtx opt-out: a fully-offline, read-only tool (only an EXPLICIT
                    // needsCtx:false) skips the whole login+lock+idle lifecycle and runs against a
                    // bare { workspaceDir }. DEFAULT IS CTX-REQUIRED — absent or any non-false value
                    // resolves full ctx, so a mis-flagged tool errs toward (safe) login/lock, never
                    // toward silently skipping it.
                    // needsLock:false — authenticated but lockless (dataset reads). Honored by the
                    // memoized getCtx: reuse an already-locked ctx if one exists, otherwise build
                    // with acquireLock:false so the tool never acquires the Pal lock.
                    let ctx;
                    // requestMeta is transport metadata, never model-authored arguments: a harness
                    // can hand a tool counters it already holds without spending schema bytes on a
                    // parameter the model could invent values for.
                    if (t.needsCtx === false) ctx = { workspaceDir, requestMeta: extra && extra._meta };
                    else if (t.needsLock === false) {
                        ctx = await getCtx({ acquireLock: false });
                    } else {
                        ctx = await getCtx();
                    }
                    // Hard freshness gate, checked on the memoized base ctx (never the per-request
                    // wrapper below) so a passing check's ctx._driftGate = "ok" persists for the
                    // rest of the session instead of being reset by the next request's wrapper.
                    // Only applies to the standard ctx+lock path — needsCtx:false tools never touch
                    // the server, and needsLock:false (dataset reads) query the server directly
                    // rather than acting on local file content.
                    if (t.needsCtx !== false && t.needsLock !== false) {
                        const gate = await ensureFreshStart(ctx, t.name);
                        if (gate) {
                            const content = [{ type: "text", text: gate.message }];
                            const stats = usage.contentStats(content);
                            usage.recordToolCall(workspaceDir, t.name, stats.bytes, stats.tokens, {
                                errored: true, rawBytes: stats.bytes, returnedBytes: stats.bytes,
                                resultCacheHits: 0, resultCacheMisses: 0,
                                durationMs: Number(process.hrtime.bigint() - started) / 1e6
                            });
                            return { isError: true, content };
                        }
                    }
                    // Metadata is request-local; never mutate the memoized authenticated context.
                    if (extra && extra._meta) {
                        const sessionId = extra._meta["palsync/sessionId"] || (extra._meta["palsync/runtime"] && extra._meta["palsync/runtime"].sessionId);
                        if (sessionId) usage.bindUsageTallySession(workspaceDir, sessionId);
                        ctx = Object.assign(Object.create(ctx), { requestMeta: extra._meta });
                    }
                    const res = await t.run(ctx, args || {});
                    if (ctx && ctx.lifecycle && t.needsLock !== false) ctx.lifecycle.onActivity(); // reset idle timer; re-lock after an idle release (skip for lockless tools)
                    // A tool may return its own MCP content blocks (e.g. pal_screenshot's image);
                    // honor them. Otherwise fall back to the text message.
                    const content = (res && Array.isArray(res.content))
                        ? res.content
                        : [{ type: "text", text: res.message || stableStringify(res, 2) }];
                    // ONE central isError rule: a result is an MCP error only when the tool marked it
                    // toolError (invalid request / unusable environment) or set isError itself. A
                    // behavioral outcome — a failed exercise, a render error, a compile/validation
                    // finding, a push/lock refusal — is a normal result the agent must read, never an
                    // error. Flagged text must stand alone: Pi throws with the joined text only.
                    const toolError = !!(res && (res.toolError === true || res.isError === true));
                    // T3: meter palsync's own context contribution (bytes + est. tokens returned to the agent).
                    if (ctx && ctx.workspaceDir) {
                        const stats = usage.contentStats(content);
                        usage.recordToolCall(ctx.workspaceDir, t.name, stats.bytes, stats.tokens, {
                            errored: toolError,
                            rawBytes: res && res._usage && res._usage.rawBytes != null ? res._usage.rawBytes : stats.bytes,
                            returnedBytes: stats.bytes,
                            resultCacheHits: Math.max(0, lintCache.readStats(workspaceDir).hits - cacheBefore.hits),
                            resultCacheMisses: Math.max(0, lintCache.readStats(workspaceDir).misses - cacheBefore.misses),
                            durationMs: Number(process.hrtime.bigint() - started) / 1e6
                        });
                    }
                    if (res && Array.isArray(res.content)) return { content, isError: toolError ? true : res.isError };
                    return toolError ? { content, isError: true } : { content };
                } catch (err) {
                    logErr("tool '" + t.name + "' failed: " + stackOf(err));
                    const content = [{ type: "text", text: "palsync tool '" + t.name + "' failed: " + (err && err.message ? err.message : String(err)) }];
                    const stats = usage.contentStats(content);
                    const cacheAfter = lintCache.readStats(workspaceDir);
                    usage.recordToolCall(workspaceDir, t.name, stats.bytes, stats.tokens, {
                        errored: true,
                        rawBytes: stats.bytes,
                        returnedBytes: stats.bytes,
                        resultCacheHits: Math.max(0, cacheAfter.hits - cacheBefore.hits),
                        resultCacheMisses: Math.max(0, cacheAfter.misses - cacheBefore.misses),
                        durationMs: Number(process.hrtime.bigint() - started) / 1e6
                    });
                    return { isError: true, content };
                }
            })
        );
    }
    for (const entry of pending) registerOne(entry.tool);
    // Answer tools/list from toolSchema.js instead of the SDK's own conversion. The input schemas
    // are identical; this drops per-tool boilerplate the SDK adds ($schema, zod's MAX_SAFE_INTEGER
    // bounds, the default execution.taskSupport) that every host would otherwise put in the prompt.
    definitions = serializeToolDefinitions(pending.map(entry => entry.tool));
    server.server.removeRequestHandler("tools/list");
    server.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: definitions }));
    return server;
}

// Process-level safety net. ASYMMETRIC on purpose:
//   - unhandledRejection: usually a stray background reject (e.g. a failed idle-release) — the
//     server is still healthy, so LOG LOUDLY and KEEP SERVING. Never swallow: a recurring reject
//     must stay visible in stderr so it can be diagnosed, not papered over.
//   - uncaughtException: process state may be corrupt — a logged clean exit(1) beats limping on.
function installProcessGuards() {
    process.on("unhandledRejection", (reason) => {
        logErr("UNHANDLED REJECTION (kept alive — server still serving): " + stackOf(reason));
    });
    process.on("uncaughtException", (err) => {
        logErr("UNCAUGHT EXCEPTION (exiting cleanly — process state may be unsafe): " + stackOf(err));
        process.exit(1);
    });
}

async function main() {
    installProcessGuards();
    const workspaceDir = process.env.PALSYNC_WORKSPACE || process.cwd();

    // Memoize the build as a PROMISE so two concurrent first tool calls share one login +
    // one lock lifecycle (the old `if (!ctx) ctx = await build()` let both pass the null
    // check and build twice). A failed build resets so the next call can retry cleanly.
    // Dataset reads must NOT acquire a Pal lock (spec): they use acquireLock:false and
    // reuse an already-locked ctx if one exists, so a prior locked session is shared.
    let lockedPromise = null;
    let unlockedPromise = null;
    const getCtx = (opts = {}) => {
        const wantLock = opts.acquireLock !== false;
        if (wantLock) {
            if (!lockedPromise) {
                lockedPromise = buildContext(workspaceDir, { log: logErr, acquireLock: true })
                    .catch(err => { lockedPromise = null; throw err; });
            }
            return lockedPromise;
        }
        if (lockedPromise) return lockedPromise;
        if (!unlockedPromise) {
            unlockedPromise = buildContext(workspaceDir, { log: logErr, acquireLock: false })
                .catch(err => { unlockedPromise = null; throw err; });
        }
        return unlockedPromise;
    };
    const server = createServer(getCtx, workspaceDir);

    // Lock the pal the moment this session opens — not lazily on whichever tool call happens to
    // be first. Per David (2026-09-10): "it should have been locked when I opened it." Kicking
    // this off now (rather than waiting for the first tool call) also means every tool, including
    // a read-only first call like pal_status, reuses this SAME resolved+locked session from the
    // start instead of getCtx's acquireLock:false branch building a separate one that never
    // locks at all (that mismatch was why "get the status of this pal" reported "unlocked" even
    // though nothing had actually failed to lock — no lock attempt had been made yet).
    // Registering tools above never touched the network — this is the first real request, fired
    // here without blocking the server from answering tools/list. A hard failure (bad
    // credentials, pal not found) is logged loudly; a normal DENIAL (someone else holds it) is
    // not an exception — it resolves normally with lifecycle.lockState.acquired:false, and
    // surfaces to the user the moment any tool call reads that state (e.g. pal_status's message,
    // or a write tool's own "couldn't acquire the lock" refusal) — there's no channel in MCP to
    // pop an error before any tool has been called.
    getCtx().catch(err => {
        logErr("could not open+lock this pal at session start: " + stackOf(err));
    });

    const transport = new StdioServerTransport();
    // EPIPE et al.: if the client end hiccups, a stream 'error' with no listener becomes an
    // uncaughtException. Degrade gracefully — log it, don't crash the session over a write blip.
    transport.onerror = (err) => logErr("stdio transport error: " + stackOf(err));
    process.stdout.on("error", (err) => logErr("stdout stream error (" + (err && err.code ? err.code : "?") + "): " + stackOf(err)));
    process.stdin.on("error", (err) => logErr("stdin stream error (" + (err && err.code ? err.code : "?") + "): " + stackOf(err)));

    await server.connect(transport);

    // Client closed the pipe → the session is over. Release the lock explicitly and exit 0
    // (rather than relying on the event loop draining), so no orphan server lingers and the
    // pal isn't left locked. Two triggers feed one idempotent shutdown:
    //   - stdin 'end': the SDK's stdio transport only listens for 'data'/'error' (verified) —
    //     it never notices the client hanging up, so we watch for it ourselves.
    //   - protocol onclose (server.server.onclose, fired after SDK cleanup): covers an
    //     explicit transport close. Set post-connect on purpose — connect() chains it.
    let shuttingDown = false;
    const shutdown = async (why) => {
        if (shuttingDown) return;
        shuttingDown = true;
        logErr(why + " — releasing lock and shutting down");
        // T3: session-end footprint summary, through the same stats core pal_stats serves.
        try {
            const stats = require("../core/sessionStats");
            logErr("session stats —\n" + stats.formatSessionStats(stats.buildSessionStats(workspaceDir, { tools: TOOLS })));
        } catch (_e) { /* never block shutdown */ }
        try {
            if (lockedPromise) {
                const ctx = await lockedPromise.catch(() => null);
                if (ctx && ctx.lifecycle) await ctx.lifecycle.release("client-disconnected");
            }
        } catch (err) {
            logErr("release on disconnect failed (lock auto-reclaims next session): " + stackOf(err));
        }
        process.exit(0);
    };
    process.stdin.on("end", () => shutdown("client disconnected (stdin ended)"));
    process.stdin.on("close", () => shutdown("client disconnected (stdin closed)"));
    server.server.onclose = () => shutdown("transport closed");

    logErr("serving for workspace " + workspaceDir);
}

module.exports = { createServer, main, installProcessGuards, TOOLS, SERVER_INSTRUCTIONS };
