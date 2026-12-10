---
name: pal-loop
description: "Use for large or long autonomous Pal builds: brain dump, one proposal, an approved spec.json, then build each chunk and verify every check. Load when the user says 'spec out', 'plan this pal', 'interview me', or 'long autonomous build', wants a new pal from scratch, or work spans sessions. Everything else uses pal-fix, the direct method."
---

# pal-loop — one proposal, approved spec.json chunks, build to done

`pal-loop` is the one skill for large work. It interviews, records one approved contract
(`spec.json` in the workspace root, git-tracked), then builds every chunk without asking again
— except for danger the user did not approve. `pal-fix` stays the default for ordinary changes.

**Hard rules:**
- **Never invent facts** — no made-up stats, prices, testimonials, or business rules. A rule
  you cannot mine is a question for the user, never a guess.
- **User taste is recorded, not invented.** Capture reference sites, brand, and stated
  preferences verbatim under `constraints`.
- **Every check is a user flow the user can read.** One sentence, the user's words, observable
  end state. A check you cannot state that way is not a check yet.

The approved `spec.json` is the contract: `outcome`, `approvedRisks`, `contracts`,
`constraints`, `nonGoals`, and `chunks` (each chunk a user-visible slice holding 1–5 checks).
Never change a check sentence, the outcome, a fixed contract, or `approvedRisks` without the
user. Everything else — the plan inside a chunk, the file layout, the order of work — is yours.
Only `blockers`, `notes`, and script mechanics (logged in `notes`) are yours to edit after
approval. Chunk progress is never stored; `palsync completion check` computes it.

The goal is **done** when every scripted check passes `pal_exercise {"check":"<id>"}` on the
final pushed version (tool receipts in `.palsync/tool-evidence.jsonl` are the only proof;
spec.json stores no pass flag), every review-only check passes the fresh-context verifier, and
`palsync completion check` reports `COMPLETE` or `BLOCKED_HANDOFF`.

How much to verify per change, and whether a final review runs, is decided in
[`../shared/references/verification.md`](../shared/references/verification.md). Read it once.

`pal-loop` orchestrates the `palbuilder-*` skills; it never replaces them. Never invent
PalBuilder syntax from generic web knowledge.

## Roles

- **You (main agent):** mine, propose, plan each chunk, brief, review diffs, run the checks,
  decide. Keep your context small; you do not write most of the code.
- **Builder:** one subagent (a mid-tier model such as Sonnet) that writes the code. One writer
  at a time in a checkout. Reuse the **same builder** for fixes (send it the failures), so it
  keeps what it learned. Give it: the spec.json path, the chunk to build, the skills to load,
  the fixed contracts, and "push, then report files changed and pushes; do not claim behavior".
- **Verifier:** a **new** subagent with no conversation history, given only spec.json, the
  blocker list, and this instruction: "run `pal_exercise {"check":"<id>"}` for every scripted
  check except blocked and dependent-blocked ones — return BLOCKED for those and do not send
  them back to the builder — judge each review-only check from `pal_screenshot` captures
  (desktop; mobile too at Thorough, for a layout change, or when a check names mobile) with
  the `palbuilder-frontend` UI bar loop, run `pal_test` for each workflow, do not edit files,
  return PASS/FAIL/BLOCKED per check with the tool output for each FAIL."

No subagents available → you do both roles, and still verify against spec.json, not memory.

## The flow

```
brain dump → proposal → spec.json + check review → user approves once → per chunk:
plan → builder → pal_exercise → fix (max 3) → final verify → completion check
```

### 1. Start

- In Pi, before calling a required inactive `pal_*` tool, call `pal_tools` once with its exact name,
  then call it directly.
- `pal_status` (activate it first in Pi if inactive); server newer than your last pull →
  `pal_pull` before edits.
- Not a git repo → `git init && git add -A && git commit -m "loop start"`. Commit an
  uncommitted approved spec.json first. Never stash, reset, or discard uncommitted work.
- Existing `spec.json`: approved and incomplete → resume at step 6; complete → commit it, then
  start new. Approved `GOAL.md` and no spec.json → `palsync spec migrate` (once), commit spec.json, then resume.
  A **draft** spec whose `notes` say build not started (step 5) → ask whether to build now; on
  yes set `status: approved`, commit, and go to step 6.
- Run `palsync doctor` only on first setup or when a failure points at the environment.

### 2. Brain dump

The user writes everything they want. Do not re-interview the whole pal or map it up front.
**Mine before you ask:** the workspace, any site/doc the user points at, and the first
description — turn what you find into proposed answers. Confirming a proposal costs seconds; an
open question costs minutes. Never ask for something the user already said.

**Existing pal:** inspect only what the change touches (`pal.json`, the named pages, fragments,
workflows, datasets, `pal_impact` on shared fragments) and scope the outcome to the change. Add
one regression check that the existing behavior the user cares about still works.

### 3. Proposal (one message)

Talk like a product engineer. Most users do not write code: ask what the Pal must do and decide
the engineering yourself from the palbuilder-* skills.

Cover these in the proposal; turn into questions (at most 4) only what mining did not answer:
purpose and people, journeys (these become the checks), business rules, visible copy, scope,
integration (most pals: none).

**Ask about business policy; decide engineering defaults** (required-field checks, error states,
duplicate-submit protection, `confirm` on destructive actions, types, files, skills, workflow
shape). On a new pal, ask whether to use CloudPiston Resource
(`../palbuilder-core/references/pal-chain.md`) for modals, toasts, validation, and paging.

The proposal is **one message**: a plain-language summary with no dataset, workflow, or file
names, the chunk list with its check sentences, the risky actions, the decided defaults, and at
most 4 open questions:

```
HERE'S WHAT I'LL BUILD — correct anything that's wrong:
1. What it does: …   2. Who uses it: …   3. How it works: …   4. What it keeps: …
5. Chunks: C1 … (A1 …, A2 …), C2 …
6. Risky, approved up front: …
7. Already decided (say if wrong): …
8. I need your answer on: …
```

A second round happens only if an answer opens a new decision.

### 4. Write spec.json

```json
{
  "version": 1,
  "status": "draft",
  "outcome": "Staff track service requests from open to closed.",
  "approvedRisks": ["Deletes the old status field and its data."],
  "contracts": ["New request", "Customer email"],
  "constraints": [],
  "nonGoals": [],
  "chunks": [
    { "id": "C1", "title": "Create and list requests", "dependsOn": [],
      "checks": [
        { "id": "A1", "sentence": "Staff create a request; it shows as Open.",
          "script": { "workflow": "console", "steps": [
            { "click": "New request", "expect": ["Customer email"] },
            { "fill": { "customerEmail": "request-{{runId}}@example.com" },
              "click": "Create", "expect": ["request-{{runId}}@example.com"] },
            { "click": "request-{{runId}}@example.com", "expect": ["Open"] }
          ] } },
        { "id": "A9", "sentence": "The console looks professional on desktop and mobile." }
      ] }
  ],
  "blockers": [],
  "notes": []
}
```

**Checks:**
- 1–5 checks per chunk; chunks are user-visible slices, never engineering tickets. One check per
  user flow, including each important rejection path (invalid input, forbidden action) and, for
  existing pals, one regression flow. A prototype needs only the happy paths.
- A check with a `script` is **script-verified**: the object is the exact `pal_exercise`
  arguments (`steps`, optional `workflow`, `initial`, `viewport`, `browser`). Read
  `../shared/references/exercise-authoring.md` before you write steps. Script every flow you can.
- A check without a `script` is **review-only** (look and feel, wording quality). Keep these few.
- Each script must prove its sentence: assert the end state the sentence names (`expect`) and
  the absence it implies (`absent`), with unique `{{runId}}` data scoped by `within`. A script
  that passes when the feature is missing is a defect.
- Write scripts against the words and input names in spec.json, so the build can satisfy them.
  Put every label a script clicks or fills in `contracts` or in the check sentence.

Run **`pal_spec_lint`** and clear every error.

### 5. Check review, then approval (gate)

Read [references/spec-review.md](references/spec-review.md) and run the fresh-context review: a
reviewer with only spec.json compares each script with its sentence and the outcome. Fix or
reject each finding with a reason; `owner: user` findings go to the user as plain questions.

Then show the user the final plain-language summary — outcome, chunks and check sentences, risks,
decisions the review changed — never the raw JSON. When the user approves and wants the build,
set `status: approved` and commit; that approval is the contract, and from here you build with
no more questions except the danger stop in step 7. **Spec-only:** if the user asked only for
the spec or plan, not the build, keep `status: "draft"`, add a `notes` entry
"Approved by the user on <date>; build not started", commit, and report the spec (chunks,
checks, risks, decisions); start step 6 only when the user wants the build.

### 6. Build each chunk

In dependency order. One builder brief per chunk: the builder follows
[references/execute.md](references/execute.md) and the owning skills, runs `pal_impact` before it
edits a shared page or fragment, pushes, and runs `pal_sync_datasets` with an explicit
`datasets` list of only the changed datasets the spec authorizes — after pushing a new or
changed dataset definition, before any runtime verification. Review its diff yourself (`git diff`)
for scope, duplication, and contract names before you verify.

- Load the owning skills just in time: `palbuilder-frontend` (with its UI bar),
  `palbuilder-workflow`, `palbuilder-data`, and any other surface skill.
  Before creating the first page, fragment, script, style, workflow, or dataset, read
  `../palbuilder-core/references/pal-json.md`: every created Pal object uses its
  typed manifest wrapper (`{ "string", "<Type>": {...} }`); never guess or flatten it.
  Dataset field types: [references/palbuilder-types.md](references/palbuilder-types.md).
  New pal: start from the
  template with `cp` per [references/execute.md](references/execute.md).
- **Push is part of verify, never a separate approval.** Runtime tools see only the pushed
  version: push each slice — the push is the lint gate. Use `pal_validate` only to reproduce a
  bug or to check without pushing.
- Run `pal_exercise {"check":"<id>"}` for every scripted check in the chunk. Run the cheap
  checks yourself after each chunk; the fresh-context verifier runs at step 8.
  [references/verify-mechanics.md](references/verify-mechanics.md) explains how to read
  screenshot, exercise, and dataset results.
- A failed check is a defect in the build until proven otherwise. If the script is wrong (a
  selector, a wait, a scope), fix only its mechanics, keep every assertion its sentence needs,
  and record the change and reason in `notes`. Never weaken a check to pass.
- Send every failure (check id + tool output) to the same builder. Push, then re-verify only the
  failed checks plus anything the fix touched. After **three** verify rounds that still fail on
  one check: add `{ "check": "<id>", "reason": "…", "tried": "…" }` to `blockers`, skip every
  chunk that depends on it (the gate reports those checks blocked as "depends on C<n>"), and
  continue with the independent chunks. Do not stop the run for a blocker.
- If a bad version was pushed, restore the known-good local source and push it again; git alone
  does not restore the server.
- Commit after each chunk.

### 7. Danger stop

After approval, stop only for danger **not** in `approvedRisks`: unapproved data delete or
overwrite, unapproved permission change, or server drift that conflicts with a teammate's newer
server edits. Stop, alert, and wait. Everything else in the approved spec runs to the end.
`approvedRisks` never replaces an operation's own confirmation gate (for example a typed phrase
required to recreate a dataset or delete rows): when such a gate needs the user's input, record a
blocker for the affected checks and continue with the independent chunks; never supply the phrase
yourself. Deploy stays human-only: never deploy.

### 8. Final verify

Start the fresh-context verifier (see Roles): it gets the blocker list too, skips blocked and
dependent-blocked checks (it does not send them back to the builder), runs every other scripted
check, and judges every review-only check against the final pushed version. Send failures back to
the same builder (max 3 rounds per check, as in step 6); a check that still fails becomes a blocker.

### 9. Done

Run `palsync completion check` first. Under `review: auto`, if it returns `REVIEW_FAILED`,
run one fresh-context `pal-review`, report its verdict, then re-run `palsync completion check`.
The `review` setting still applies: **off** → no review; **ask** → offer a final review;
**auto** → the review above. Under `auto` the gate returns `REVIEW_FAILED` until a fresh PASS
review exists. A spec with no scripted check returns `REVIEW_ONLY` under off/ask: no tool
proved it, so offer `pal-review` and do not report it complete. At the end
`palsync completion check` must report `COMPLETE` or `BLOCKED_HANDOFF`.
Commit. Report: what shipped (per chunk), the check results, human gates (`captured:false`
screenshots name exactly what a person must look at), and decisions you made (also in `notes`).
**Blockers last**: each one with its reason, what you tried, and what the user must decide.
Session stats: call `pal_stats` once if wanted (the only telemetry read). For a formal
QA/eval report, use the `qa-report` skill.

## Hard invariants

- Never edit a check sentence, the outcome, a fixed contract, or `approvedRisks` without the user.
- Automated PalSync messages (completion checks, gate output) are never user approval.
- Never weaken or delete a check, or write a blocker, to finish faster.
- Never invent copy, facts, or assets. Never violate a constraint or non-goal.
- Never create or alter a dataset the spec says the pal only consumes.
- Runtime tools verify the pushed version: push before runtime checks.
- A claim without tool evidence is not a pass. Failed or unrun verification is not PASS.
- Destructive operations obey confirmation gates. Never deploy; deployment is human-only.

## What this skill does NOT do

- Specify visual design — the builder styles against the UI bar in `palbuilder-frontend/SKILL.md`.
- Fix bugs, single features, or ordinary enhancements — **pal-fix** does those directly,
  without a spec file.
