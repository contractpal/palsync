# SEO operating rules (AuditHelm + PalSync)

Shared by `seo-triage`, `seo-striking`, `seo-fix`, `seo-geo`, `seo-verify`, and `seo-autofix`. One site per
workspace: the site is this pal, and AuditHelm uses the client linked in `.palsync/audithelm.json`.

## Site files

- `.palsync/seo-context.md`: the positioning brief. Read it before you propose content. Its rules win
  over generic SEO advice.
- `.palsync/seo-baseline.json`: the SEO drift baseline.
- `.palsync/seo-reports/YYYY-MM-DD-<skill>.md`: dated reports (today's date).

## Linked-site check (first step of every SEO skill)

Run `palsync audithelm status --json`. If `configured` is false or `linkedClientId` is null, stop and
tell the user to run `/audithelm-init`. Do not guess a clientId.

## Tools

- **MCP (`palsync` server):** `audithelm_clients`, `audithelm_triage {all?}`,
  `audithelm_striking_distance {minImpressions?=100, minPos?=8, maxPos?=20}`, `audithelm_crawl_pages`,
  `audithelm_dataforseo`, `audithelm_keyword_metrics {keywords, location?, language?, refresh?}`,
  `audithelm_keyword_ideas {mode, seeds?, domain?, competitorDomain?, location?, language?, limit?, minVolume?, refresh?}`
  (`seeds`: `seeds` 1-20; `site`: optional `domain`, default client; `competitor_ranked`: `domain` = competitor host, required;
  `gap`: `competitorDomain` = competitor host, required),
  `audithelm_update_finding {findingId, status?, assignee?, note?, dismissReason?}`,
  `audithelm_recheck`, and the fix-data reads `audithelm_link_checks {brokenOnly?=true}`,
  `audithelm_page_facts {url?}`, `audithelm_requirements {reqIds?}`. Omit `clientId`: the tools use
  the linked client.
- **CLI fallback** (when the tools are not listed): `palsync audithelm triage|striking-distance|crawl-pages|dataforseo|keyword-metrics|keyword-ideas|recheck|link-checks|page-facts|requirements --json`
  and `palsync audithelm update-finding <findingId> [--status <s>] [--note <text>] [--dismiss-reason <text>] --json`.
- **Local checks:** `palsync seo lint --dir . [--domain <host>] --json`, `palsync seo schema --dir . --json`,
  `palsync seo agentic --dir . --json`, and
  `palsync seo drift --diff|--snapshot --baseline .palsync/seo-baseline.json --dir . --json`.
- `audithelm_update_finding` and `audithelm_recheck` change live AuditHelm state. `audithelm_recheck`
  queues a paid check. Run them only in the skill that calls for them. Only `seo-verify` runs a recheck, and
  `seo-autofix` after the user agrees.

## Rule 1: fix-forward diff gating

Never auto-push or bulk-edit a live PalBuilder site. One exception: items in the AUTO class of
`seo-autofix-classes.md` may be fixed and pushed without per-diff approval when all local checks
(`seo lint`, `seo schema`, `seo drift --diff`, and `seo agentic` when relevant) pass. Every other
change still needs explicit approval. Before any other `pal_push` / `palsync push`, show each change as:

```
FILE: <path in this pal>
ISSUE: <AuditHelm findingId / GSC row / check rule>
PROPOSED DIFF: <unified diff>
WHY: <one sentence>
```

Then stop and wait for explicit approval of that diff. Approval covers only the diffs shown. One site
per push.

## Rule 2: 4-field recommendation rubric

Every proposed SEO change states all four fields. A recommendation without them is not ready.

- **Observation:** the AuditHelm or GSC evidence (findingId, rule id, query + impressions + position, crawl row).
- **Dependency:** what this change unblocks, or what must land first.
- **Failure check:** how we verify nothing broke (`seo lint`/`schema`/`drift --diff` result, recheck rule state).
- **Leading indicator:** the first metric that should move (impressions, CTR, position, rule pass) and when to look.

## Rule 3: tool and data rules

- Run `seo lint`, `seo schema`, and `seo drift --diff` (and `seo agentic` for robots/llms changes)
  before every push. Errors block the push. The checks report `${...}` values and `<c:fragment>`
  includes as **dynamic**, not missing. Do not "fix" a dynamic value.
- Never add `aggregateRating` or `review` to `SoftwareApplication` JSON-LD unless real ratings are
  visibly rendered on that page. If they are not, omit the properties.
- `audithelm_dataforseo`: trust `labScore` only when `labState === "complete"`. While `labState` is
  `"pending"`, `labScore` is `0` or empty and means nothing; say "lab pending".
- `audithelm_update_finding` errors: palsync rejects an invalid `status`, or `Dismissed` without
  `dismissReason`, locally as `invalid_input` (nothing is sent). AuditHelm itself answers
  `unknown_action` for an invalid assignee, a value it rejects, or an internal failure. Valid statuses:
  `Open`, `In progress`, `Awaiting client`, `Awaiting platform`, `Resolved`, `Dismissed`.
- `audithelm_striking_distance`:
  - `groupedByPage: true` → `pages[]` each has `page` (exact URL), `upsideClicks`, and `queries[]`.
    Flag every query that appears under 2 or more URLs as **keyword cannibalization**, with each URL,
    position, and impressions.
  - `groupedByPage: false` → older data or a CSV import. The `pages[]` / `queries[]` lists are not
    paired. Do not infer which page ranks for a query, and do not claim cannibalization.
  - Upside = impressions × 0.10 − clicks. It is an estimate from a sample, not the full property.
- `audithelm_recheck` returns `state: "already_running"` when a check runs. That is not an error.

## Drift guard (pre-push)

1. Run `seo drift --diff`. If it reports `baselineMissing` or `baselineInvalid`, stop: a snapshot is
   needed first (`/audithelm-init` creates it). Never snapshot to clear a pre-push diff.
2. Mark every `added`, `removed`, and `changed` route, and `robotsChanged`, EXPECTED (matches an
   approved diff) or UNEXPECTED.
3. An UNEXPECTED change to a title, canonical, H1, robots, or JSON-LD type is a **BLOCK**.
4. Report verdict `PASS` or `BLOCK` and a route / field / before / after / EXPECTED|UNEXPECTED table.

Snapshot (`seo drift --snapshot`) only after an approved push is done, in `seo-verify`.

## Content and evidence rules

- Never invent customers, numbers, certifications, ratings, or quotes. Mark unknown facts `TODO_FACT`.
- JSON-LD describes only what the page visibly shows: FAQPage text matches visible text,
  BreadcrumbList matches the real URL hierarchy, Organization `sameAs`/`logo`/`url` are real live values.
- Do not stuff keywords. Proposals stay in line with `.palsync/seo-context.md`.
- SEO skills propose and check. Only an explicit user approval leads to a push, except AUTO-class
  fixes (Rule 1).
