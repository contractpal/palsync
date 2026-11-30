---
name: seo-triage
description: "/seo-triage: read-only top-5 SEO action plan from AuditHelm + GSC."
---

# seo-triage: ranked top-5 SEO action plan

Follow `../shared/references/seo-rules.md` (rubric, diff gating, tool and data rules). Read-only: do
not update findings, edit site files, recheck, or push.

1. Linked-site check (rules file). If the site is not linked, stop and point to `/audithelm-init`.
   Read `.palsync/seo-context.md`.
2. Call in parallel: `audithelm_triage`, `audithelm_striking_distance`, `audithelm_dataforseo`
   (CLI fallback per the rules file).
3. Note `groupedByPage`. If `true`, list every query under 2+ URLs as **keyword cannibalization**.
   Use `labScore` only when `labState === "complete"`; otherwise say "lab pending".
4. **Technical pass:**
   - `audithelm_crawl_pages`: non-200 URLs, redirect chains (`finalUrl` ≠ `url`), canonicals that point
     off-host or to a redirect, missing or duplicate titles, meta descriptions, and H1s.
   - Failing technical rules and active findings from the triage (keep each `findingId`).
   - `palsync seo lint --dir . --domain <linked host> --json`; map each issue to a file. Dynamic values
     are not missing.
   - Check that the sitemap exists locally and that `robots.txt` references it.
5. **Content pass:** from the striking-distance rows and the brief, find title/H1/intro/internal-link
   gaps, cannibalization, missing E-E-A-T proof, and missing BOFU/comparison pages.
6. Merge into a **top-5 action plan**, ranked by: blocking technical issues first, then estimated
   `upsideClicks`, then effort. Each item has:
   - title, AuditHelm `findingId` (or "none"), and the GSC queries/upside it targets;
   - the 4 rubric fields (Observation, Dependency, Failure check, Leading indicator);
   - the next skill: `/seo-fix <findingId>`, `/seo-striking`, or `/seo-geo`.
7. Write the report to `.palsync/seo-reports/YYYY-MM-DD-seo-triage.md` and show the top 5.
