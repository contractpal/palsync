---
name: seo-striking
description: "/seo-striking: striking-distance queries, cannibalization, page diffs."
---

# seo-striking: striking-distance pages and fixes

Follow `../shared/references/seo-rules.md`. Do not edit site files or push. Approved diffs go
through `/seo-fix` or a manual push after the checks.

1. Linked-site check (rules file). If the site is not linked, stop and point to `/audithelm-init`.
   Read `.palsync/seo-context.md`.
2. `audithelm_striking_distance` (defaults: positions 8–20, ≥ 100 impressions).
3. If `groupedByPage: true`:
   - Flag every query that appears under 2+ URLs as **keyword cannibalization** (query, each URL,
     position, impressions).
   - Take the top 5 pages by `upsideClicks`.

   If `groupedByPage: false`: say the data is unpaired (older snapshot or CSV import), use the top 5
   of `pages[]` and `queries[]` separately, and make no cannibalization claim.
4. Map each top page URL to its source in this pal (page shell plus `<c:fragment>` includes). If no
   file matches, say so.
5. For each page, read the current title, H1, intro, and inbound internal links. Propose targeted
   title / H1 / intro / internal-link changes for its queries, in line with the brief. No keyword
   stuffing.
6. **Cannibalization** (only with `groupedByPage: true`): choose one primary URL by intent fit and
   upside. Propose consolidate, differentiate, or canonical/internal-link changes for the others.
7. Output `FILE / ISSUE / PROPOSED DIFF / WHY` blocks with the 4 rubric fields and the target queries
   (impressions, position). Save to `.palsync/seo-reports/YYYY-MM-DD-seo-striking.md`.
