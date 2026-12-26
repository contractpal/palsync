"use strict";
// What the "Quick" build mode changes in the injected agent instructions. "Planned" changes
// nothing. Quick has to REPLACE the planned-mode wording, not just add to it: two rules that
// contradict each other leave the agent to pick one.
//
// Every `from` must be a single line fragment found in the bundled file (test/buildMode.test.js
// enforces it), so an edit to that file cannot silently turn a replacement into a no-op.

// Keys are paths relative to bundled-context/.
const QUICK_EDITS = {
    "CLAUDE.md": [
        ["3. **Scope** — state the done-when checks (`pal-fix`); confirm first only for schema, destructive, or permission changes.",
            "3. **Scope** — decide and build; confirm first only as the Quick build section says."],
        ["7. **Verify** — prove each done-when check on the pushed version with a tool; the push result's `Verify next` line names the checks (`shared/references/verification.md`). Failed → back to step 4.",
            "7. **Look** — one `pal_screenshot` of the pushed main screen to confirm it is not broken, then hand it to the user. Tests wait until they keep it."],
        ["- `pal-loop` (written spec.json) is optional: use it only when the user asks for a spec or plan, for a new pal from scratch, for work that will span sessions, or when several business decisions are still open.",
            "- New pals are built directly (Quick build section). `pal-loop` only when the user asks for a spec or plan."]
    ],
    "skills/pal-loop/SKILL.md": [
        ["description: \"Use for large or long autonomous Pal builds: brain dump, one proposal, an approved spec.json, then build each chunk and verify every check. Load when the user says 'spec out', 'plan this pal', 'interview me', or 'long autonomous build', wants a new pal from scratch, or work spans sessions. Everything else uses pal-fix, the direct method.\"",
            "description: \"Only when the user asks for a spec or plan ('spec out', 'plan this pal', 'interview me') or an approved spec.json is already in progress. A new pal from scratch does NOT load this: build it directly.\""]
    ],
    "skills/pal-fix/SKILL.md": [
        ["Use pal-loop only when the user asks for a spec or plan, for a new pal from scratch, or for multi-session work.",
            "New pals are built directly too. Use pal-loop only when the user asks for a spec or plan."],
        ["- it is a new pal from scratch;", "- an approved spec.json is already in progress;"]
    ],
    "skills/palbuilder-core/SKILL.md": [
        ["new pal (always ask)", "new pal (use it without asking)"]
    ],
    "skills/palbuilder-core/references/pal-chain.md": [
        ["- **New pal:** always ask the developer whether to use CloudPiston Resource before building UI",
            "- **New pal:** use CloudPiston Resource without asking, and say so, before building UI"],
        ["it's a decision to confirm, not assume.", "the developer can change it later."]
    ]
};

const QUICK_SECTION = [
    "## Build mode: Quick (prototype first)",
    "",
    "The user builds Pals visually: put a working prototype in front of them, then add features over",
    "iterations. This section overrides any skill or reference that says to plan, spec, ask, or test first.",
    "",
    "- **Build directly, new pals included.** No proposal, no spec.json, no `pal-loop` — unless the user",
    "  asks for a spec or plan, or an approved spec.json is already in progress.",
    "- **Write all the code yourself.** No builder, reviewer, or verifier subagents.",
    "- Load only the `palbuilder-*` skills the code needs.",
    "- **Decide, don't ask.** On a new pal use CloudPiston Resource. Make the product choices and name",
    "  the important ones in a line each; features such as starter templates are welcome. Never invent",
    "  facts (prices, statistics, testimonials, real business rules).",
    "- **Ask first only** before deleting or overwriting existing data or files, changing who can access",
    "  what, changing the schema of a dataset that holds data, or a business decision that would be",
    "  expensive to reverse. New datasets need no approval.",
    "- **Push, then look once:** one `pal_screenshot` of the main screen; fix a `renderError` or a",
    "  visibly broken layout. No `pal_exercise`, test scripts, regression, or final review, whatever the",
    "  verification and review settings say.",
    "- **Hand it over:** how to open it, what it does, what is left out, that it is untested, and two or",
    "  three next steps.",
    "- **When the user keeps it** or asks for tests, write test cases for what was built, then follow",
    "  `verification.md` and the review setting."
].join("\n");

function quickEdit(key, text) {
    let out = text;
    for (const [from, to] of QUICK_EDITS[key] || []) out = out.split(from).join(to);
    return out;
}

module.exports = { QUICK_EDITS, QUICK_SECTION, quickEdit };
