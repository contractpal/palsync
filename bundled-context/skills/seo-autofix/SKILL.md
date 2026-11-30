---
name: seo-autofix
description: "/seo-autofix: full audit; push safe AUTO fixes, recommend HUMAN items for approval."
---

# seo-autofix: fix all safe findings, recommend the rest

Follow `../shared/references/seo-rules.md` and `../shared/references/seo-autofix-classes.md`.

1. **Site and check.** Linked-site check (rules file). If the site is not linked, stop and point to
   `/audithelm-init`. Read `.palsync/seo-context.md`. Use the latest check. If there is no check or
   it is older than 7 days, ask the user once before `audithelm_recheck` (it queues a paid check).
   After a recheck, stop until it completes; `state: "already_running"` is not an error.
2. **Gather.**
   - `audithelm_triage {all: true}`: all failing results and active findings.
   - `audithelm_requirements {reqIds: [...]}` for the failing reqIds (how to fix each rule).
   - `audithelm_crawl_pages`, `audithelm_page_facts`, `audithelm_link_checks` (broken links only).
   - `audithelm_dataforseo` and `audithelm_striking_distance` (data rules in the rules file).
   - CLI fallback: `palsync audithelm triage|requirements|crawl-pages|page-facts|link-checks|dataforseo|striking-distance --json`.
   If a fix-data tool reports that AuditHelm must be updated, say so and continue with the rest.
3. **Classify** every failing result and finding as AUTO or HUMAN with the allow-list in
   `seo-autofix-classes.md`. Unsure → HUMAN.
4. **AUTO.** Apply every AUTO fix in this pal's files without asking. Then run:
   - `palsync seo lint --dir . --domain <linked host> --json`
   - `palsync seo schema --dir . --json`
   - `palsync seo agentic --dir . --json` when robots.txt, llms.txt, or the sitemap changed
   - `palsync seo drift --diff --baseline .palsync/seo-baseline.json --dir . --json` (drift guard)

   `seo drift --diff` exits 1 on any change, and AUTO edits are expected changes. Drift rows caused
   by the AUTO changes you just made do not block: review them. Block only on drift rows you did not
   intend (for example lost JSON-LD, title, canonical, or robots on pages you did not touch).
   Lint, schema, or agentic `errors`, an unintended drift row, or a push-gate BLOCK stops the push:
   revert or fix that change and run the checks again. When all pass, push this one site (`pal_push` / `palsync push`) with no per-diff approval. The push updates
   the source pal; a human deploys it. For each fixed finding:
   `audithelm_update_finding {findingId, status: "In progress", note: "palsync autofix: <change>"}`.
5. **Lighthouse loop.** After the AUTO push, run `palsync seo audit --json` (or `pal_seo_audit`).
   It runs Lighthouse on the test instance for every page with status 200. The fields are under
   `envelope` in the `--json` output. `envelope.lighthouse.lowest` is the lowest score (0-100) per
   category. `envelope.lighthouse.pages[<page>]` has the category scores, the `failed` count, and
   the `report` path, or `skipped` and `reason`. Each failed audit is an `envelope.diagnostics` row
   with `code: "lighthouse:<audit-id>"` (max 8 per page). When Lighthouse is disabled or skipped
   for the whole run, `envelope.lighthouse` is `{ skipped: true, reason }`: report the reason and
   make no Lighthouse fixes. The full reports are
   in `.palsync/lighthouse/`: when you need more detail, or a page has more than 8 failed audits,
   read the `audits` in its `.report.json` with score < 0.9. Lighthouse is advisory:
   it never blocks a push. The target is every
   category on every page >= 95. For each failed audit, classify it with `seo-autofix-classes.md`:
   apply the AUTO technical fixes, run the step 4 checks, push, and run the audit again. Stop after
   3 rounds, when every score is >= 95, or when no score improved in a round. A page with
   `skipped` in `lighthouse.pages` gets no fixes; report its `reason`. Failed audits that need a claim or
   content change are HUMAN: add them to step 6.
6. **HUMAN.** Write one recommendation per item with the 4 rubric fields, and the
   `FILE / ISSUE / PROPOSED DIFF / WHY` block when a diff applies. Do not apply them. Ask the user
   which to approve with the structured question tool (multi-select). Apply only the approved items,
   run the step 4 checks again, and push.
7. **Report.** Write `.palsync/seo-reports/YYYY-MM-DD-autofix.md`: the AUTO changes with their
   finding ids, the HUMAN items with status `approved` or `pending`, the final Lighthouse scores
   per page, the rounds used, and the Lighthouse audits that still fail. Tell the user to deploy in
   PalBuilder, then run `/seo-verify` after the deploy.
