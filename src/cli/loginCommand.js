"use strict";
// `palsync login [--otp] [--cloud <url>] [--user <name>]` — interactive terminal login that stores
// the password in the OS keychain and, for OTP-protected accounts, the shared server session.
//
// This is the entry point a HUMAN uses when an agent/MCP call fails with "OTP required": the
// agent has no terminal to type a code into, but the session token lands in the keychain keyed by
// (cloud, user), so the agent's next call picks it up. --otp asks for the one-time code up front
// and marks the account as requiring a code (so palsync/Chip ask for a code instead of
// ever trying a code-less password login, which counts toward lockout).
const { login } = require("../auth/credentials");
const { BACK } = require("../core/back");
const session = require("../core/session");

const USAGE = [
    "Usage: palsync login [--otp] [--cloud <url>] [--user <name>]",
    "",
    "  --otp            this account needs a one-time code (TOTP) on this cloud: prompt for it,",
    "                   log in, and remember the OTP session in the keychain (shared by every",
    "                   pal/enterprise on that server, and by palsync and Chip).",
    "  --cloud <url>    cloud base URL (default: pick from a list)",
    "  --user <name>    account (default: pick from cached accounts / prompt)"
].join("\n");

function parse(argv) {
    const f = { otp: false, cloud: undefined, user: undefined, help: false };
    const need = (i, name) => { const v = argv[i + 1]; if (v === undefined) throw new Error(name + " requires a value"); return v; };
    for (let i = 0; i < argv.length; i++) {
        const a = argv[i];
        if (a === "--help" || a === "-h") f.help = true;
        else if (a === "--otp") f.otp = true;
        else if (a === "--cloud") { f.cloud = need(i, "--cloud"); i++; }
        else if (a === "--user") { f.user = need(i, "--user"); i++; }
        else throw new Error("Unknown argument: " + a + "\n\n" + USAGE);
    }
    return f;
}

async function run(argv, { loginImpl = login } = {}) {
    const flags = parse(argv);
    if (flags.help) { console.log(USAGE); return 0; }
    if (!process.stdin.isTTY && loginImpl === login) {
        console.error("palsync login needs an interactive terminal (it prompts for the password / one-time code).");
        return 1;
    }
    // Mark the ACCOUNT as requiring a code BEFORE contact whenever we know cloud + user, so a failure
    // mid-way still leaves it marked and later calls (palsync and Chip) ask for a code instead of sending
    // a bare password. OTP is per account: another account on the same cloud may not use it.
    if (flags.otp && flags.cloud && flags.user) session.setOtpAccount(flags.cloud, flags.user, true);

    const result = await loginImpl({ cloudUrl: flags.cloud, username: flags.user, otp: flags.otp });
    if (result === BACK) { console.error("Login cancelled."); return 1; }
    if (flags.otp) session.setOtpAccount(result.cloudUrl, result.username, true);
    console.log("Logged in as " + result.username + " @ " + result.cloudUrl +
        (flags.otp ? " — OTP session stored; palsync and Chip share it until it has been idle ~1 hour." : "."));
    return 0;
}

module.exports = { run, parse, USAGE };
