"use strict";
// Typed errors for OTP-protected CloudPiston accounts. Kept in lib/ (no src/ dependency) so the
// API manager can throw them.
//
//   OTP_REQUIRED — we KNOW this account needs a one-time code and have no live session token
//                  (never logged in, idle past the TTL, or the server answered 402). Callers must
//                  ask the human for a code. They must NEVER retry with the stored password: an
//                  OTP account answers a code-less password login with INVALIDOTP, which counts as
//                  a failed attempt toward account lockout.
//   OTP_FAILED   — a login WITH a code was rejected (wrong/expired code or bad credentials).
//                  Don't treat it as a bad password (don't wipe the stored one); retry sparingly.

class OtpRequiredError extends Error {
    constructor(cloudUrl, username, reason) {
        super(
            "OTP Code Required: " + username + " @ " + cloudUrl + (reason ? " (" + reason + ")" : "") + ".\n" +
            "Ask the user for their current one-time code (from their authenticator app), then call the " +
            "`pal_otp_login` tool with it and retry. (In a plain terminal: `palsync login --otp`.) " +
            "Ask once — if the code is rejected, stop and tell the user. Never retry with the password alone: " +
            "repeated code-less or wrong logins can lock the account."
        );
        this.name = "OtpRequiredError";
        this.code = "OTP_REQUIRED";
        this.cloudUrl = cloudUrl;
        this.username = username;
    }
}

class OtpFailedError extends Error {
    constructor(cloudUrl, username) {
        super("Login with a one-time code failed for " + username + " @ " + cloudUrl +
            " (wrong or expired code, or invalid credentials).");
        this.name = "OtpFailedError";
        this.code = "OTP_FAILED";
        this.cloudUrl = cloudUrl;
        this.username = username;
    }
}

module.exports = { OtpRequiredError, OtpFailedError };
