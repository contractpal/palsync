"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const { browserViolation } = require("../src/core/browserGuard");
const guard = require("../src/core/guardHook");

const SAFE = '--user-data-dir="$(mktemp -d)" --disable-extensions';
const CH = '"/c/Program Files/Google/Chrome/Application/chrome.exe"';

test("the exact default-profile launches that caused the lockout are blocked", () => {
    assert.ok(browserViolation('CH=' + CH + '; "$CH" --headless=new --screenshot=a.png file:///x'));
    assert.ok(browserViolation(CH + " --headless=new --disable-gpu --screenshot=a.png file:///x"));
    assert.ok(browserViolation('"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --headless'));
});

test("bare names, launcher verbs and the Edge protocol are blocked", () => {
    for (const cmd of ["chrome --headless", "msedge --headless", "google-chrome-stable x", "chromium-browser x",
        "cd /tmp && chrome --headless", "start msedge https://x", 'start "" chrome https://x',
        "Start-Process chrome https://x", "cmd /c start microsoft-edge:https://x"]) {
        assert.ok(browserViolation(cmd), cmd);
    }
});

test("both flags together are allowed; either alone is not", () => {
    assert.equal(browserViolation(CH + " " + SAFE + " --headless"), null);
    assert.equal(browserViolation("chrome --user-data-dir=/tmp/p1 --disable-extensions"), null);
    assert.match(browserViolation("chrome --user-data-dir=/tmp/p1"), /disable-extensions/);
    assert.match(browserViolation("chrome --disable-extensions"), /default profile/);
    assert.match(browserViolation("chrome --user-data-dir=/tmp/p --disable-extensions-except=/x"), /disable-extensions/);
});

test("a user-data-dir that IS the real profile does not count as throwaway", () => {
    for (const dir of ['"C:\\Users\\d\\AppData\\Local\\Google\\Chrome\\User Data"',
        "'C:/Users/d/AppData/Local/Microsoft/Edge/User Data'", "/home/d/.config/google-chrome", "/home/d/.config/chromium"]) {
        assert.match(browserViolation("chrome --user-data-dir=" + dir + " --disable-extensions"), /real browser profile/, dir);
    }
    assert.match(browserViolation('chrome --user-data-dir="" --disable-extensions'), /empty/);
});

test("unrelated commands that merely mention a browser are untouched", () => {
    for (const cmd of ["ls bundled-context/skills/shared/references/console-chrome-exception.md",
        "npm i chrome-launcher", "git status", "node bin/palsync.js icon --preview a.svg", "echo hello"]) {
        assert.equal(browserViolation(cmd), null, cmd);
    }
});

test("the guard denies shell browser launches and leaves other shell commands alone", () => {
    const run = (tool, command) => guard.evaluate({ mode: "claude", cwd: "/w", event: { tool_name: tool, tool_input: { command } } });
    for (const tool of ["Bash", "PowerShell"]) {
        const denied = run(tool, "chrome --headless --screenshot=a.png file:///x");
        assert.equal(denied.decision.blocked, true);
        assert.equal(denied.output.hookSpecificOutput.permissionDecision, "deny");
        assert.match(denied.output.hookSpecificOutput.permissionDecisionReason, /JumpCloud/);
        assert.equal(run(tool, "chrome " + SAFE).decision.blocked, false);
        assert.equal(run(tool, "git status").output, null);
    }
    assert.equal(run("Read", "chrome --headless").decision.blocked, false, "only shell tools are inspected");
});
