---
name: pal-fix
description: "Default for any change to an existing pal (the direct method): bug fixes, enhancements, new pages, fields, datasets, or workflows. Use pal-loop only when the user asks for a spec or plan, for a new pal from scratch, or for multi-session work."
---

# pal-fix — the direct method: done-when checks, minimal diff, prove it

The default path for work in an existing pal. No spec.json, build plan, or interview:

- **Bug fix** — reproduce → root cause → minimal correction → prove it (the fix loop below).
- **Enhancement or new feature** — inspect current behavior → done-when checks → localized
  change → prove it (the enhancement loop below).

## Use pal-loop instead only when

- the user asks for a spec, plan, or a written contract;
- it is a new pal from scratch;
- the work will span more than one session, so the checks must survive in a file; or
- several business decisions are open that one short confirmation cannot settle.

Size alone is not a reason: a new page or screen, a new dataset or schema change, several
connected workflows, a permission or security redesign, or new destructive behavior stays direct,
but **confirm first** (enhancement loop step 2). A change that would contradict an approved spec.json
check, fixed contract (`contracts`), or constraint is the user's decision: ask. A business rule the user has not
decided is a question, not a guess.

A fix to a widely-used fragment or workflow is still a fix — it just gets wider verification.

## The fix loop

1. **Reproduce with a tool** — never from the description alone: `pal_validate` (offline
   errors), `pal_test` (server compile), `pal_fetch`/`pal_preview` with `expect:` (web
   render), `pal_screenshot` (any render), `pal_exercise` (a behavior bug — trigger the
   action, assert the wrong result with `expect`/`absent`). State the failure in one line
   with the tool output that shows it. **Can't reproduce → set `needs-info`, ask the user for
   repro steps, and do not guess.** Before fixing, check `git log` and available prior decision
   notes for evidence that the change is already implemented or was previously rejected;
   report that state instead of overwriting it.
2. **Isolate.** Read only the failure path — the failing fragment/workflow, the files it
   calls, the dataset it reads. Don't survey the whole pal. `pal_impact` is mandatory before
   editing an existing page or fragment that other files reference; silent for new files.
3. **Minimal diff**, using the restraint ladder and prefactor rule in
   `../pal-loop/references/execute.md`. Reuse before building, platform before library, touch
   only the lines this fix needs. Don't "improve" adjacent code.
4. **Prove the original failure is fixed.** `pal_push` first (it runs the full offline
   validation as its gate — no separate `pal_validate`), then re-run the step-1 reproduction
   at the highest seam that showed the bug:
   - CSS/layout bug → render the affected area (`pal_screenshot`, or `pal_fetch` for
     server-rendered text).
   - Workflow bug → `pal_test`, then re-run the behavior that was wrong.
   - Behavior bug → re-run the failing `pal_exercise` flow with `expect` for the new value and
     `absent` for the old one when edit/delete/replace behavior is involved.
   - Console render fix → `pal_screenshot`: `captured:true` with `renderError` null = fixed;
     `captured:false` → `HUMAN GATE:` eyeball entry, don't claim the render fixed.
     (Full rule: `../pal-review/references/console-render-verification.md`.)
   - User asked to "test console/web/transaction" → `../shared/references/test-requests.md`.

   If the failure can be demonstrated and then shown fixed at a strong enough seam, that is
   enough. Do not add unrelated screenshots, exercises, or server tests to a fix that did not
   involve them.
5. **Regression — only when the fix reaches beyond itself.** A shared fragment/workflow, auth,
   transactions, destructive actions, or a dataset change gets regression coverage:
   `pal_regression` when `baseline/baseline.json` exists, otherwise `pal_fetch` the touched
   page(s) and confirm key content still renders. An isolated fix does not; say so instead.
6. **Report** in one paragraph: cause, change, evidence (before/after tool output), and
   anything you deliberately did not check. No spec file, no build plan.

## The enhancement loop

1. **Inspect current behavior** at the touched surface (`pal_fetch`/`pal_screenshot`/`pal_exercise`,
   or the code path) — a new feature has no failure to reproduce. Run `pal_impact` before editing a
   referenced page or fragment.
2. **State the done-when checks** — one to five lines the user would recognize, each an
   observable end state (e.g. "typing in Search narrows the employee table by name"). Include the
   rejection path that matters (invalid input, forbidden action). More than five means the change
   is too big for one pass: split it.
   **Confirm first, in one short message,** when the change adds a dataset or schema change,
   deletes or overwrites data, changes who can see or do what, or hides a business decision:
   show the checks and the risky part, and wait for a yes. Otherwise state the checks and proceed.
3. **Localized change** — fix-loop steps 2–3: the restraint ladder, reuse, and a prefactor only
   when the structure fights the change. A new page or workflow follows the owning
   `palbuilder-*` skill.
4. **Prove it** — `pal_push`, then check each done-when line at the cheapest seam the
   verification policy allows; report as in step 6, one line per check with its evidence.

## Inherited rules

- **Verification is proportional, not optional.** `../shared/references/verification.md` is the
  policy; step 4 is its `pal-fix` shape. Failed or unrun verification is never a PASS.
- **Never deploy** — deployment is a human action in PalBuilder.
- **Push is a verify step** — push to validate and to let runtime tools see the change; never a separate approval step.
- **Handle drift** — `pal_status` before the first push; server moved → `pal_pull`/`pal_merge`
  first.
- **Two attempts, then block** — still failing → stop; state what failed (exact tool output),
  what you tried, what you need. Never use force/bypass flags to bury a failure.
