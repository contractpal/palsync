---
name: seo-geo
description: "/seo-geo: AI-search readiness (robots.txt, llms.txt, answer blocks)."
---

# seo-geo: AI-search readiness

Follow `../shared/references/seo-rules.md`. Do not edit site files or push.

1. Linked-site check (rules file). If the site is not linked, stop and point to `/audithelm-init`.
   Read `.palsync/seo-context.md` first.
2. Run `palsync seo agentic --dir . --json` (robots.txt AI crawlers, `llms.txt`, 404 handling).
3. Optional context: `audithelm_striking_distance` for the pages that matter most.
4. **robots.txt:** search/retrieval bots (`OAI-SearchBot`, `Claude-SearchBot`, `PerplexityBot`,
   `ChatGPT-User`, `Claude-User`) must be allowed for public pages. Training bots (`GPTBot`,
   `ClaudeBot`, `Google-Extended`, `CCBot`) are a separate policy: present allow vs block as an owner
   decision, never decide it silently. Each bot needs its own `User-agent` group.
5. **`/llms.txt`:** propose one if absent: site name, one-line summary, and links to the key product,
   pricing, docs, and comparison pages, grounded in the brief.
6. **Answer blocks:** for the top pages (from striking distance or the brief), check for a
   self-contained 40–80 word answer near the top that names the product and states the fact without
   surrounding context. Propose rewrites where missing.
7. Present the proposals as `FILE / ISSUE / PROPOSED DIFF / WHY` with the 4 rubric fields. Robots or
   llms changes need `seo agentic` before any push. Save to
   `.palsync/seo-reports/YYYY-MM-DD-seo-geo.md`.
