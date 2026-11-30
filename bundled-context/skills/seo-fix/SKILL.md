---
name: seo-fix
description: "/seo-fix <findingId>: one AuditHelm finding to a checked local fix; stops before push."
---

# seo-fix: one finding to a checked local fix

Follow `../shared/references/seo-rules.md`. Argument: the AuditHelm `findingId`. The AUTO/HUMAN
classes are in `../shared/references/seo-autofix-classes.md`; `/seo-autofix` fixes all AUTO items.

1. Linked-site check (rules file). If the site is not linked, stop and point to `/audithelm-init`.
2. `audithelm_triage` and find the finding in it. If it is absent, stop and say so.
3. `audithelm_update_finding {findingId, status: "In progress", note: "palsync: fix in progress"}`.
   On `invalid_input` or `unknown_action`, report the error (rules file) and continue locally.
4. Inspect the local files the finding concerns:
   - **JSON-LD** (`palsync seo schema --dir . --json`): fix syntax errors and missing required fields
     for `Organization`, `SoftwareApplication`, `FAQPage`, `BreadcrumbList`. JSON-LD describes only
     what the page visibly shows. No `aggregateRating`/`review` without visible ratings on that page;
     name the visible element if you include one. Do not replace `${...}` values with literals.
   - **Crawl/head** (`audithelm_crawl_pages`, `palsync seo lint`): status, redirects, canonicals,
     titles, meta descriptions, H1s, sitemap.
   - **Content:** follow `.palsync/seo-context.md`; never invent facts (`TODO_FACT`).
5. Draft the fix as `FILE / ISSUE / PROPOSED DIFF / WHY` with the 4 rubric fields.
6. Apply the diff locally only, then run:
   - `palsync seo lint --dir . --domain <linked host> --json`
   - `palsync seo schema --dir . --json`
   - `palsync seo agentic --dir . --json` when robots.txt or llms.txt changed
   - the drift guard: `palsync seo drift --diff --baseline .palsync/seo-baseline.json --dir . --json`
     (rules file).

   `seo drift --diff` exits 1 on any change. Drift rows caused by your own edit do not block: review
   them. Block only on drift rows you did not intend (for example lost JSON-LD, title, canonical, or
   robots on pages you did not touch). If lint, schema, or agentic report `errors`, drift has an
   unintended row, or a push-gate BLOCK appears, fix or revert your local edit and report.
7. **Stop.** Show the diff and check results, and ask for explicit approval to push. Do not push
   before approval, and do not set the finding to `Resolved`. After approval and push, run
   `/seo-verify <findingId>`.
