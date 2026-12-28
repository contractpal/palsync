"use strict";
// PreToolUse policy: a shell command that launches Chrome/Edge/Chromium/Brave must use a throwaway
// profile and no extensions.
//
// Observed live (twice: Edge, then Chrome headless from Chip): an agent ran the user's installed
// browser against its DEFAULT profile to render a local file. The default profile carries the user's
// signed-in state, SSO extensions and policy-installed extensions, which re-authenticate in the
// background, fail, and trip the identity provider's (JumpCloud) account lockout for that user. The
// page the agent rendered never needed any of it.
//
// Launching a browser stays allowed; launching it against the default profile does not. A command is
// allowed only when it carries BOTH `--user-data-dir=<dir>` (not a well-known default location) and
// `--disable-extensions`. Matching is textual on purpose: it catches the direct forms agents actually
// use (a path ending in chrome.exe, a bare `chrome`/`msedge` in command position, `start msedge`,
// `Start-Process chrome`, `microsoft-edge:` URIs, a `$CH` variable assigned from such a path). It does
// NOT see a script that launches a browser internally (puppeteer/playwright with channel:"chrome");
// those stay the agent's responsibility and are covered in the bundled agent context.
//
// Playwright's own bundled Chromium (what pal_screenshot / pal_exercise / `palsync icon` use) is not a
// shell command and already gets a fresh temp profile, so it never reaches this check.

const NAMES = "chrome|msedge|google-chrome(?:-stable|-beta|-unstable)?|chromium(?:-browser)?" +
    "|microsoft-edge(?:-stable|-beta|-dev)?|brave(?:-browser)?";
// A path whose final segment is a browser executable: covers "C:\...\chrome.exe", "/usr/bin/chromium",
// and the `CH="/c/Program Files/Google/Chrome/Application/chrome.exe"` assignment that precedes "$CH".
const PATH_FORM = new RegExp("[\\\\/](?:" + NAMES + ")(?:\\.exe)?(?=[\"'\\s;|&)]|$)", "i");
// A bare name in command position: start of line, after a separator, or after a launcher verb.
const BARE_FORM = new RegExp(
    "(?:^|[;&|(\\n]|\\b(?:start|Start-Process|exec|sudo|nohup|open)\\s+(?:\"\"\\s+)?(?:-FilePath\\s+)?)" +
    "\\s*[\"']?(?:" + NAMES + ")(?:\\.exe)?[\"']?(?=\\s|$|;|\\|)", "i");
// The Windows protocol handler launches Edge with the default profile and accepts no profile flags.
const EDGE_URI = /\bmicrosoft-edge:/i;

// Quoted values are captured whole: the real Windows profile ("...\Chrome\User Data") contains a space.
const USER_DATA_DIR = /--user-data-dir(?:=|\s+)(?:"([^"]*)"|'([^']*)'|(\S+))/i;
const DISABLE_EXTENSIONS = /--disable-extensions(?![-\w])/i;
// Where each browser keeps the profile a person actually uses.
const DEFAULT_PROFILE = /(?:google[\\/]+chrome|microsoft[\\/]+edge|bravesoftware[\\/]+brave-browser|chromium)[\\/]+user data\b|\.config[\\/]+(?:google-chrome|chromium|microsoft-edge|BraveSoftware)|library[\\/]+application support[\\/]+(?:google[\\/]+chrome|microsoft edge|chromium)/i;

const REASON = "Blocked: this command launches a browser without a throwaway profile. Launching the " +
    "default profile (or any profile with extensions) lets SSO/policy extensions re-authenticate in the " +
    "background, fail, and lock the user's account out of JumpCloud. Re-run it with BOTH " +
    "--user-data-dir=<a fresh temp directory> and --disable-extensions, e.g. " +
    "--user-data-dir=\"$(mktemp -d)\" --disable-extensions --no-first-run --disable-sync " +
    "(PowerShell: --user-data-dir=\"$env:TEMP\\chip-browser-$(Get-Random)\"). The temp directory must not be " +
    "the browser's real User Data directory. To render a page or icon, prefer pal_screenshot, " +
    "pal_exercise, or `palsync icon`, which use Playwright's own isolated Chromium.";

function launchesBrowser(command) {
    return PATH_FORM.test(command) || BARE_FORM.test(command) || EDGE_URI.test(command);
}

// Returns a human-readable problem string, or null when the command is fine.
function browserViolation(command) {
    if (typeof command !== "string" || !command || !launchesBrowser(command)) return null;
    if (EDGE_URI.test(command)) return "the microsoft-edge: protocol always opens the default profile";
    const dir = USER_DATA_DIR.exec(command);
    if (!dir) return "no --user-data-dir (default profile)";
    const value = dir[1] || dir[2] || dir[3] || "";
    if (!value) return "empty --user-data-dir";
    if (DEFAULT_PROFILE.test(value)) return "--user-data-dir points at a real browser profile: " + value;
    if (!DISABLE_EXTENSIONS.test(command)) return "no --disable-extensions";
    return null;
}

module.exports = { browserViolation, launchesBrowser, REASON };
