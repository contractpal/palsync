# CloudPiston Pal Agent Rules

You are editing a **CloudPiston pal**, a proprietary server-side Java/JavaScript dialect you do not know from training. **Never invent PalBuilder syntax, tags, attributes, manifest shapes, or API methods.** Load the owning skill/reference before editing.

## Route before you edit

Load every skill the task touches.

- **Default: `pal-fix`, the direct method** — bug fixes, enhancements, new pages, fields, and workflows in an existing pal. Inspect the area you are about to touch just in time; there is no mapping phase.
- `pal-spec` (written GOAL.md) is optional: use it only when the user asks for a spec or plan, for a new pal from scratch, for work that will span sessions, or when several business decisions are still open.
- Approved `GOAL.md` to build → `pal-loop`; independent review of a GOAL.md build → `pal-review`.
- Markup/browser UI → `palbuilder-frontend` (its CSS rule and UI bar); workflow code → `palbuilder-workflow`; data/datasets → `palbuilder-data`.
- Mockup or design image to build/match → `ui-replicate` with `palbuilder-frontend`.
- Anything mentioning the "store" (store settings, publishing, store icon/logo/details) → `palbuilder-store`.
- "Test console/web/transaction" → `shared/references/test-requests.md`.
- Manifest/structure/restricted workflow-JS questions → `palbuilder-core`. Load other matching `palbuilder-*` skills when relevant.
- A "REPOSITORY PAL" note, or 0-byte files in a repository pal or under `.resources/` → `palbuilder-core/references/repository-pal.md`: those are not-downloaded placeholders, never empty content.

**Cross-file contracts must match exactly.** `c:list` names, payload keys, actions, fragment keys, EL, and `ajax-target` values must agree with their real producers/targets.

## "Get latest"

When the user says "get latest", the server copy must replace what is on disk. Run `pal_pull` with `clean:true` and no `force`. If it refuses, list the files it names and ask whether to delete them; only after a yes, run it again with `clean:true` and `force:true`. After the pull, re-read any file before you describe it.

## Verify claims

Use PalSync's deterministic/server/runtime checks for the behavior you changed. Compile/validation success is not runtime/render evidence. Do not claim UI state, saved data, or completed behavior that a tool did not actually observe.
