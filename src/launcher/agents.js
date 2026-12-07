"use strict";
// Agent registry + launch. The picker lists the agents actually INSTALLED on this machine
// (command found on PATH); whichever one you pick is launched in the workspace with the right
// context injected. Launch spawns the agent CLI inheriting the terminal (portable handoff); on
// Windows we go through the shell so `claude.cmd` resolves.
const { spawn } = require("child_process");
const { commandOnPath } = require("../platform/commandOnPath");

// `mcp` = how palsync registers its sync server for this agent: "claude" (.mcp.json),
// "codex" (project-scoped .codex/config.toml + trust entry in ~/.codex/config.toml — see
// registerCodexProject.js), "pi" (project-scoped .pi/mcp.json: palsync + Playwright; the launcher
// adds codemode so deferred MCP tools are callable from a script), "opencode" (opencode.json),
// or false. `key` is the --agent flag value.
const AGENTS = [
    { id: "claude-code", key: "claude", label: "Claude Code", command: "claude", args: [], mcp: "claude" },
    { id: "codex", key: "codex", label: "Codex", command: "codex", args: [], mcp: "codex" },
    { id: "pi", key: "pi", label: "Pi", command: "pi", args: ["--tools", "+codemode"], mcp: "pi" },
    { id: "opencode", key: "opencode", label: "OpenCode", command: "opencode", args: [], mcp: "opencode" },
    { id: "gemini", key: "gemini", label: "Gemini CLI", command: "gemini", args: [], mcp: "gemini" },
    { id: "cursor", key: "cursor", label: "Cursor", command: "cursor-agent", args: [], mcp: "cursor" },
    { id: "copilot", key: "copilot", label: "GitHub Copilot CLI", command: "copilot", args: [], mcp: "copilot" },
    { id: "antigravity", key: "antigravity", label: "Antigravity", command: "agy", args: [], mcp: "antigravity" }
    // future: { id: "cline", ... }
];

// Agents installed on this machine. If none are detected (unexpected — palsync was launched
// somehow), fall back to the full registry so the picker is never empty; launch() then surfaces
// a clear "not on PATH" message.
function available() {
    const installed = AGENTS.filter(a => commandOnPath(a.command));
    return installed.length ? installed : AGENTS.slice();
}

// Resolve an explicit --agent value ("claude" | "codex" | an id) to a descriptor, or null.
// Works regardless of `available` so opt-in agents are reachable by flag before they're menu-listed.
function resolve(key) {
    if (!key) return null;
    const k = String(key).toLowerCase();
    return AGENTS.find(a => a.key === k || a.id === k) || null;
}

// Default interactive pick (single live option in v1). Returns an agent descriptor.
async function pick(prompt) {
    const opts = available();
    if (prompt) return prompt(opts);
    const { loadClack } = require("../platform/uiPrompts");
    const clack = await loadClack();
    const choice = await clack.select({
        message: "Open with which agent?",
        options: opts.map(a => ({ value: a.id, label: a.label }))
    });
    if (clack.isCancel(choice)) return null;
    return opts.find(a => a.id === choice);
}

// Session display name so other Claude sessions (ListAgents) can find this one: "chip-<pal>" when
// launched from Chip, "palsync-<pal>" from the command line. Only Claude Code supports -n.
// No spaces/shell metacharacters: on Windows the spawn goes through a shell.
function sessionName(palName, prefix) {
    const base = String(palName || "").trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
    return base ? prefix + "-" + base : null;
}
function sessionArgs(agent, palName, prefix) {
    const name = agent && agent.id === "claude-code" ? sessionName(palName, prefix) : null;
    return name ? ["-n", name] : [];
}

// Spawn the agent in the workspace, handing over the terminal. Returns the child process.
function launch(agent, { cwd, stdio = "inherit", palName } = {}) {
    const useShell = process.platform === "win32"; // resolve .cmd shims on Windows
    const child = spawn(agent.command, agent.args.concat(sessionArgs(agent, palName, "palsync")), { cwd, stdio, shell: useShell });
    child.on("error", (err) => {
        if (err && err.code === "ENOENT") {
            const manual = [agent.command].concat(agent.args || []).join(" ");
            process.stderr.write(
                "\nCould not launch '" + agent.command + "'. Make sure " + agent.label + " is installed and on PATH.\n" +
                "Your workspace is ready — open it manually:  cd " + cwd + " && " + manual + "\n"
            );
        } else {
            process.stderr.write("\nFailed to launch agent: " + (err && err.message ? err.message : err) + "\n");
        }
    });
    return child;
}

module.exports = { AGENTS, available, pick, launch, resolve, sessionName, sessionArgs };
