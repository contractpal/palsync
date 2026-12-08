---
name: pal-review
description: "Load for fresh independent review of a completed build against GOAL.md. Produces a verdict and fixes; does not edit."
---

# pal-review — fresh-eyes evaluation against the goal

`pal-review` is a thorough **final** review. Run it only when the user requests it or the active
review setting is Automatic, after implementation is complete — never mid-build.

Run in a **fresh session or subagent — never the context that wrote the code**. That session
is biased toward its own output; bias separation is the whole point. Open cold, judge whether
the build meets the contract. pal-loop ran the *tests* (compile/validate); you run the *eval*
(correct and good against the goal). Exception: re-run `pal_validate` yourself — fresh run,
never pal-loop's self-report.

## Inputs (read all, first)
- **Activate the verification tools before anything else.** On lazy-tool harnesses only a core
  set is active. If `pal_tools` is available (lazy profile), call it with query
  `"browser runtime screenshot exercise debug"` and confirm `pal_screenshot`, `pal_exercise`, and
  `pal_debug` are active; otherwise (eager profile — full set at boot) the required tools are
  already active. When acceptance criteria require direct dataset verification, activate dataset tools with
  `pal_tools("datasets")` before querying or counting. A review that never ATTEMPTED activation may not claim the tools were unavailable — record the activation result
  (or its exact error) in REVIEW.md; a missing attempt caps the verdict at CHANGES-NEEDED.
- Run `palsync review brief` first. Treat its EVIDENCE LEDGER as primary evidence; open source
  files only for criteria listed under `NO EVIDENCE` or for a specific failed/ambiguous proof.
- `GOAL.md` (must be `status: approved`) — the contract: outcome, acceptance checks, fixed
  contracts, constraints, non-goals, and the builder's `## Notes` and `## Blockers`.
- `../palbuilder-frontend/SKILL.md` UI bar and `../shared/references/anti-slop.md` —
  UX/hierarchy/state/target/responsive bar and anti-slop fingerprints for visually significant screens.
- Built artifacts: `pal_fetch` each web page (server-rendered HTML); workflow/fragment files
  on disk.

## The review arms

If fresh-context reviewer dispatch fails, do not silently self-review. Put `BIAS WARNING: review ran in build context (dispatch error: <err>)` at the top of REVIEW.md. Whenever a BIAS WARNING is present, the Verdict section must read `CHANGES-NEEDED`; a PASS verdict heading anywhere in REVIEW.md alongside the warning is itself a defect.

### 1. Conformance (always runs)
- **Run `pal_validate` and paste its verdict line — a review with no `pal_validate` run is
  invalid.** It mechanically checks: (a) each `c:list` `name` matches a DataList the workflow
  produces and isn't swapped with the `id` alias; (b) each `ajax-target` matches a real
  element id; (c) each fragment `action=` has a matching workflow case; (d) `test=` EL syntax
  is real (`${...}` with `eq`/`empty`, no `==`). What it canNOT check — that each `${key}` a
  fragment reads is set by the workflow payload on the rendering path — you verify in arm 2.
- Every `## Fixed contracts` copy string **verbatim** in served output — `pal_fetch expect:[strings]`
  (per-string found/missing verdict, no HTML dump). Real output, not source.
- Every nav link routes to a real page — no dead links.
- Every acceptance check actually met — the full set. Read each check's script: a script that
  would pass without the behavior its sentence names is a finding, even if it passed.
- Check new-pal resource ordering; existing pals are not retrofitted unless the goal says so.
- Constraints and non-goals not violated; datasets the pal only consumes not altered.

Output: per-criterion PASS / FAIL with evidence, citing each finding's check id or GOAL.md section. The
evidence cell must name the exact proof artifact (`pal_fetch expect` result, `pal_exercise`
step, `pal_screenshot captured:true`, or file:line trace); vague "code inspection" is not a
proof artifact for rendered output or data effects.

### 2. Quality / behavior (always runs)
- `pal_test` confirms a workflow *compiles*, not that its logic is correct. For **every** write
  action the build exposes, trace it hop-by-hop with real `file:line` citations: triggering element → action
  routed in the workflow → request params read → record operation → payload keys set →
  fragment EL/`c:list` refs consuming those exact keys. One row per action (table in the
  output template). **Any hop you cannot point at a real line → that action FAILS** —
  compiling-but-wrong and untraceable-but-compiling are the same verdict.
- Where runnable, ALSO exercise each write action live: `pal_exercise` with the action's
  inputs, `expect` the persisted value, `absent` the pre-edit value (catches duplicate
  insert). A passing exercise is the strongest evidence class for a data-effects criterion;
  a failing one is a finding with the step output as evidence.
- IF authoring exercises THEN read `../shared/references/exercise-authoring.md` first.
- Use unique `{{runId}}` data and assert the complete persisted effect.
- Most common mistakes: unscoped duplicate-text clicks (scope with `within`) and missing `absent:` after delete.
- **Code trace is necessary but not sufficient for write-action PASS.** If `pal_exercise` is
  available and a write action was not exercised, mark that action `NOT VERIFIED` and the
  verdict `CHANGES-NEEDED` with a fix task to run the exercise. Do not convert a plausible
  file:line trace into a data-effects pass.
- **Code health (advisory — never changes the verdict).** Start from the review brief's DUPLICATE
  CODE block: for each span, note a shared helper/fragment or say why the repetition is fine. For
  the files your action trace already opened, note only clear instances of: **duplicated code**
  (the same logic in two fragments/workflows: extract and share), **scattered edit** (one
  behaviour needing coordinated edits in many files: gather it), **repeated switch** (the same
  `case`/`if` chain on the same value in several places: one shared lookup), **speculative
  generality** (parameters, hooks, or files no goal check needs: delete), **unclear name** (an
  id/function whose name hides what it does: rename). Quote file:line. Rate each `clear` or
  `possible`; omit `possible` unless there are none of the other kind. No extra file reads for
  this beyond the listed spans; no fix tasks.

- Copy on-brand per the GOAL.md constraints and copy, not just present?
- Layout meets the `palbuilder-frontend` UI bar: hierarchy, primary action, grouping, states.
- Colors and fonts in `styles/styles.css` are coherent and match any brand constraints the goal
  records.
- A console pal with no recorded explicit font decision uses the system font stack and has no
  `@import`; otherwise record a visual finding.

### 3. Visual / UX (capability-gated)
Try `pal_screenshot` (or the `palsync screenshot` CLI on non-MCP harnesses) per screen.
- Review owns the responsive pair: capture the final pushed version at both desktop and mobile;
  this final review may be the first mobile capture of a route.
- **A PASS verdict requires a clean desktop AND mobile capture for every reviewed route, taken
  BEFORE REVIEW.md is written** — capturing after the review is written makes the review stale and
  fails the check a second time. `palsync review check` enforces this from durable evidence; the
  review brief's `RESPONSIVE COVERAGE` block shows current per-route coverage. If capture is
  unavailable on this machine (or automated testing is off), that is recorded and the requirement
  downgrades to a human eyeball gate — never a silent pass.
- Capture both desktop and mobile for every page-level screen. `designAudit.errors > 0` is a hard
  visual failure; list each rule and screenshot as evidence. Audit warnings must be fixed or
  individually justified, never silently ignored.
- Apply platform-chrome exceptions outside `#cp-root` only through `../shared/references/console-chrome-exception.md`; quote the required evidence.
- IF `for t in $(rg -oN 'class="[^"]*"' fragments/ pages/ | sed -E 's/.*class="//; s/"$//' | tr ' ' '\n' | grep -v '\$' | sort -u); do rg -q "\\.$t\\b" styles/ || echo "$t"; done` prints a class token, THEN report it as a finding — it appears in markup but no shipped stylesheet defines it, so that element renders unstyled — unless it resolves to runtime CSS or a recorded local style. A finding, not a FAIL gate by itself; the fix is an existing class from the shipped stylesheets, or a new rule in readable `styles/styles.css`. Usual offenders: Bootstrap muscle-memory names (`btn`, `btn-primary`, `form-control`, `badge`, `alert-danger`).
- IF an Actions `td` contains two or more controls without a shared wrapper, fail it.
  Button variants alone do not provide grouping or mobile wrapping. If mutually exclusive state
  transitions (such as Check out and Check in) render together for one row, fail action/state
  clarity and require conditional rendering plus exercises of both states.
- **`captured:true`:** first check `renderError` — non-null = hard FAIL (compiled but threw at
  render). Null → judge each screen against the `palbuilder-frontend` UI bar and a short UX
  rubric: visual hierarchy, primary journey, Gestalt grouping, Fitts target sizing/proximity, progressive
  disclosure, spacing rhythm, legibility, color meaning/contrast, consistency, responsive behavior
  if testable, plus anti-slop fingerprints:
  gradient-blob hero, pill-everything uniform radius, and serif-on-cream-with-sage. Read
  `../shared/references/anti-slop.md` for the full list. Report each issue with screenshot + fix.
  Check the render against the `palbuilder-frontend` UI bar and
  `../shared/references/anti-slop.md`; every finding cites visible evidence.
- **`captured:false` / no screenshot tool / no vision:** do NOT guess from HTML — emit a
  `needs-human` eyeball gate naming each screen and what to confirm.
  (Full rule: `references/console-render-verification.md`.)

### 4. Regression (only if `baseline/` exists — else skip this arm entirely)
- **Run `pal_regression` yourself — a FRESH run, not pal-loop's self-report.** It does the
  mechanical half: freshness gate (stale → `needs-human`, no comparison), validate/`pal_test`/
  page-`h1s` vs baseline, `eyeball_only` → `needs_human`, caused-vs-`known_issues` split. Act
  on its `caused` list.
- Then the judgment half it can't do: `pal_screenshot` before/after diff for every
  `captured:true` baseline page — compare against `baseline/screenshots/<page>-<viewport>.png`
  asking "did anything UNTOUCHED shift," not "is it pretty." An untouched page shifting is a
  finding, same severity as a failed acceptance check.
- `eyeball_only` baseline pages get a `needs-human` regression finding (name the screen, what
  to compare) — never an assumed pass.
- Cross-check every finding against `known_issues` — an already-listed defect is NOT a new
  finding; list it under "known issues excluded" so the exclusion is auditable.

## Output — a verdict, not a fix
Write `REVIEW.md` (or a `## Review` block). **Producing it is not optional** — a build with no
REVIEW.md is incomplete. Every pass, including a re-review after fixes, overwrites REVIEW.md with
the new verdict, fresh evidence, and that pass's own complete `palsync review check` output;
chat-only verdicts are invalid.
```
# REVIEW — <project> — <date> — reviewer: fresh session
verdict: PASS | CHANGES-NEEDED
checks: <checks met>/<checks total>  — acceptance-check tally (count only checks with cited evidence)
pal_validate: <quote `ok` and `diagnosticCount` — required; missing fields make the review invalid>
## Proof ledger
| proof id | tool/file evidence | proves |
## Conformance
| check id / GOAL.md section | result | evidence (must match the required evidence class) |
## Action trace (one row per write action — an incomplete row means that action FAILS)
| action | trigger (file:line) | routed case (file:line) | params read (file:line) | record op (file:line) | payload keys set (file:line) | fragment refs consuming keys (file:line) | result |
## Quality / behavior
- <finding> — <check id> — <why it misses>
## Code health (advisory — feeds the next goal)
- <smell> — <file:line> — <clear|possible> — <suggested change>   (`none` when empty)
## Visual / UX
- <finding> — <screenshot ref or "eyeball gate: screen X"> — <fix>
## Regression [omit entirely when no baseline/ exists]
| baseline item (page/workflow) | result | evidence (baseline vs current) |
- known_issues excluded: <list>
## NOT VERIFIED — human gate
- <criterion or action> — <what a human must confirm> — <why it couldn't be verified here>
## Fix tasks (for pal-loop)
- [ ] <task> — addresses <finding> — success condition: <tool + check>
```

Session stats — call `pal_stats` once if stats are wanted. Collection is automatic; do not run a separate cost, context, or usage command.
Run every evidence-producing tool before the final REVIEW.md write. Then run `palsync review check`
from the pal workspace and paste its complete output into REVIEW.md. It reports descriptive,
source-bound exercise evidence rather than a call count; behavior evidence is required only when
action-trace/happy-path PASS rows declare testable behavior. Any flag, stale-review failure, or
verdict cap forces `CHANGES-NEEDED`; do not write PASS until the check reports `result: PASS`.
The build session runs `palsync completion check`; configured harness hooks may surface an unmet
gate, and other harnesses invoke the same CLI gate manually.

## Rules
- **Never edit code or GOAL.md.** Findings go back to the builder; a *goal* problem
  (missing/contradictory requirement) is a question for the user, not a self-edit.
- Judge only against the goal, the `palbuilder-frontend` UI bar, and
  `../shared/references/anti-slop.md`. "I'd have done it differently" is not a
  finding; "fails check A4" is. (Code-health notes are advisory and are not findings. They
  never become fix tasks and never affect the verdict.)
- **Evidence classes — PASS requires the matching evidence, or it's fabrication:**
  rendered-output criteria need `pal_screenshot`/`pal_fetch` evidence taken from a state where
  the criterion is observable (a data-effects criterion cannot PASS from an empty-list
  screenshot); behavior criteria need the complete hop-by-hop trace row; declared runnable
  write/data-effect behavior needs live `pal_exercise` evidence when the tool is available, while
  copy/layout-only criteria do not require a ritual exercise call. Anything you cannot
  verify with the tools at hand goes under `## NOT VERIFIED — human gate`, never an assumed
  pass. **A fabricated PASS is worse than an honest CHANGES-NEEDED.**
- **Proof ledger required.** Every PASS row must cite a proof id from `## Proof ledger`. Tool
  proofs name the tool and the relevant result (`pal_exercise step 2 PASS`,
  `pal_fetch expect all found`, `pal_screenshot captured:true renderError:null`). File proofs
  name exact `file:line`. A row with no proof id is not reviewed.
- **Verdict gating — PASS only when all five hold:** `pal_validate` returns `ok:true` and
  `diagnosticCount:0` (quote both fields); every write action has a complete trace row; every runnable write/data-effect action
  has passing `pal_exercise` evidence; no acceptance check sits in PASS without its evidence
  class; every reviewed route has a clean desktop and mobile `pal_screenshot` capture (or a
  recorded capture-unavailable human gate). Any one missing → CHANGES-NEEDED with fixes.
- **`pal_test` never outranks `pal_validate`.** pal_test proves the workflow COMPILES, nothing
  more; validate errors describe code that mis-renders or dies at runtime after a clean
  compile. "pal_test showed successful validation" is not a rebuttal to a validate error — the
  error stands until the code changes and validate reports 0.
- **Platform-constraint claims must cite a source.** Any "the platform can't / requires /
  rejects X" in a finding or fix task must quote its origin verbatim: a skill/reference file
  line, or an actual tool/server message from THIS session. Written nowhere → it is your
  invention; grep `.claude/skills/palbuilder-*` first and write the fix task around what the
  docs DO prescribe. (Real case: a review asserted "c:a action requires a form wrapper" —
  documented nowhere, contradicted by the tag reference — and steered the fix loop toward a
  rewrite instead of a one-line change.)

## How it fits the loop
When final review is requested, pal-loop hands off here in a fresh context after the build. You
return the verdict; pal-loop sends CHANGES-NEEDED items to its builder and re-reviews until PASS.

## What this skill does NOT do
- Does not build or fix anything — verdict and fix tasks only.
- Does not see on its own — no screenshot capability means the human eyeball gate, never
  judging blind.
