# Context architecture

Tool-definition bytes are the full advertised wire representation; skill-catalog bytes are the
deterministic name/description representation. Skill bodies are excluded from eager totals.

<!-- palsync generated: context measurement table (scripts/gen-context-architecture.js) -->

Measured on PalSync 0.30.0 from `.palsync/context-manifest.json`, the artifact
`contextInject` emits for a real workspace. Token estimates are the manifest's own
`estimatedTokens`. Regenerate with `node scripts/gen-context-architecture.js` — never hand-edit
these numbers; a hand-edit is how this table came to claim 16,689 tool-definition bytes on a
basis that could not be reproduced.

| Runtime | Section | Source | Bytes | Est. tokens | Loading |
|---|---|---|---:|---:|---|
| All | `tool-definitions` | `src/mcp/tools.js` | 31,800 | 7,950 | release-stable |
| Claude | `contract-doc` | `bundled-context/CLAUDE.md + generator stamp` | 2,318 | 580 | release-stable |
| Codex/OpenCode/Pi | `contract-doc` | `bundled-context/CLAUDE.md + generator stamp` | 4,448 | 1,112 | release-stable |
| All | `skill-catalog` | `bundled-context/skills/*/SKILL.md#frontmatter` | 3,825 | 957 | release-stable |
| Claude | `sync-section` | `src/launcher/contextInject.js#syncSection` | 1,352 | 338 | workspace-stable |
| Codex/OpenCode | `sync-section` | `src/launcher/contextInject.js#syncSection` | 1,483 | 371 | workspace-stable |
| Pi | `sync-section` | `src/launcher/contextInject.js#syncSection` | 1,914 | 479 | workspace-stable |
| All | `sync-workflow` | `src/launcher/contextInject.js#syncDetails` | 7,992 | 1,998 | on-demand |
| All | `creating-files` | `src/launcher/contextInject.js#syncDetails` | 4,978 | 1,245 | on-demand |
| All | `datasets` | `src/launcher/contextInject.js#syncDetails` | 3,524 | 881 | on-demand |
| Claude | `rule:code` | `bundled-context/rules/code.md` | 1,060 | 265 | on-demand |
| Claude | `rule:markup` | `bundled-context/rules/markup.md` | 1,237 | 310 | on-demand |
| All | `skill-body:audithelm-init` | `bundled-context/skills/audithelm-init/SKILL.md` | 3,372 | 843 | on-demand |
| All | `skill-body:console-icon` | `bundled-context/skills/console-icon/SKILL.md` | 2,876 | 719 | on-demand |
| All | `skill-body:pal-fix` | `bundled-context/skills/pal-fix/SKILL.md` | 5,375 | 1,344 | on-demand |
| All | `skill-body:pal-loop` | `bundled-context/skills/pal-loop/SKILL.md` | 6,685 | 1,672 | on-demand |
| All | `skill-body:pal-review` | `bundled-context/skills/pal-review/SKILL.md` | 16,943 | 4,236 | on-demand |
| All | `skill-body:pal-spec` | `bundled-context/skills/pal-spec/SKILL.md` | 6,751 | 1,688 | on-demand |
| All | `skill-body:palbuilder-charts` | `bundled-context/skills/palbuilder-charts/SKILL.md` | 5,701 | 1,426 | on-demand |
| All | `skill-body:palbuilder-core` | `bundled-context/skills/palbuilder-core/SKILL.md` | 3,748 | 937 | on-demand |
| All | `skill-body:palbuilder-data` | `bundled-context/skills/palbuilder-data/SKILL.md` | 15,966 | 3,992 | on-demand |
| All | `skill-body:palbuilder-email` | `bundled-context/skills/palbuilder-email/SKILL.md` | 5,806 | 1,452 | on-demand |
| All | `skill-body:palbuilder-frontend` | `bundled-context/skills/palbuilder-frontend/SKILL.md` | 10,089 | 2,523 | on-demand |
| All | `skill-body:palbuilder-realtime` | `bundled-context/skills/palbuilder-realtime/SKILL.md` | 5,099 | 1,275 | on-demand |
| All | `skill-body:palbuilder-seo` | `bundled-context/skills/palbuilder-seo/SKILL.md` | 10,809 | 2,703 | on-demand |
| All | `skill-body:palbuilder-store` | `bundled-context/skills/palbuilder-store/SKILL.md` | 14,017 | 3,505 | on-demand |
| All | `skill-body:palbuilder-workflow` | `bundled-context/skills/palbuilder-workflow/SKILL.md` | 12,379 | 3,095 | on-demand |
| All | `skill-body:qa-report` | `bundled-context/skills/qa-report/SKILL.md` | 7,426 | 1,857 | on-demand |
| All | `skill-body:seo-autofix` | `bundled-context/skills/seo-autofix/SKILL.md` | 4,589 | 1,148 | on-demand |
| All | `skill-body:seo-fix` | `bundled-context/skills/seo-fix/SKILL.md` | 2,461 | 616 | on-demand |
| All | `skill-body:seo-geo` | `bundled-context/skills/seo-geo/SKILL.md` | 1,532 | 383 | on-demand |
| All | `skill-body:seo-striking` | `bundled-context/skills/seo-striking/SKILL.md` | 1,634 | 409 | on-demand |
| All | `skill-body:seo-triage` | `bundled-context/skills/seo-triage/SKILL.md` | 1,945 | 487 | on-demand |
| All | `skill-body:seo-verify` | `bundled-context/skills/seo-verify/SKILL.md` | 1,116 | 279 | on-demand |
| All | `skill-body:ui-replicate` | `bundled-context/skills/ui-replicate/SKILL.md` | 3,785 | 947 | on-demand |

<!-- palsync generated: end -->

## Generation flow

`contextInject.inject()` sorts every disk-derived list by code unit, renders the selected host
flavor, compares bytes, and atomically replaces only changed targets while following symlinks and
preserving target mode. It then emits `.palsync/context-manifest.json`. A changed generation rotates
the former file to `context-manifest.prev.json`; an identical generation writes nothing.

The manifest orders tool definitions, contract, skill catalog, sync tail, then the on-demand sync
details and per-skill bodies; only the release-stable and workspace-stable sections above are eager.
`pal_stats` / `palsync stats` reports release-stable bytes versus the workspace-stable tail and the
first divergent section. Task files and live pal state are intentionally absent, so normal
work cannot churn generated context.

## Runtime limits

- Claude Code documents deferred tool search; other supported hosts do not expose equivalent
  third-party behavior, so PalSync does not dynamically register profiles.
- Pi receives PalSync context through `AGENTS.md`; its MCP client does not surface server
  instructions.
- Provider prompt-cache status is not observable. Manifest percentages are local estimates only.
