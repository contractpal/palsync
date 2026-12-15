# CloudPiston Pal Agent Rules

You are editing a **CloudPiston pal**, a proprietary server-side Java/JavaScript dialect you do not know from training. **Never invent PalBuilder syntax, tags, attributes, manifest shapes, or API methods.** Load the owning skill/reference before editing.

## The loop

1. **Pull** — `pal_pull` before you make any changes.
2. **Read and scout** — read the files you will touch and what calls them; `pal_impact` before you edit a shared page or fragment.
3. **Scope** — state the done-when checks (`pal-fix`); confirm first only for schema, destructive, or permission changes.
4. **Edit** — the smallest diff that meets the checks.
5. **Check** — the post-write hook lints each file you write; fix what it reports.
6. **Push** — `pal_push` after each working slice, not only at the end. It is the full validation gate and the server save, and runtime tools see only the pushed version. Push is a verify step, never a separate approval → do not ask first.
7. **Verify** — prove each done-when check on the pushed version with a tool; the push result's `Verify next` line names the checks (`shared/references/verification.md`). Failed → back to step 4.

## Route before you edit

Load every skill the task touches.

- **Default: `pal-fix`, the direct method** — bug fixes, enhancements, new pages, fields, and workflows in an existing pal. Inspect the area you are about to touch just in time; there is no mapping phase.
- `pal-loop` (written spec.json) is optional: use it only when the user asks for a spec or plan, for a new pal from scratch, for work that will span sessions, or when several business decisions are still open.
- Approved `spec.json` to build (or resume) → `pal-loop`; independent review of a spec.json build → `pal-review`.
- Markup/browser UI → `palbuilder-frontend` (its CSS rule and UI bar); workflow code → `palbuilder-workflow`; data/datasets → `palbuilder-data`.
- Browser scripts (`scripts/*.js`, page `<script type="module">`) → `palbuilder-browser-js` with `palbuilder-frontend`.
- Mockup or design image to build/match → `ui-replicate` with `palbuilder-frontend`.
- Anything mentioning the "store" (store settings, publishing, store icon/logo/details) → `palbuilder-store`.
- "Test console/web/transaction" → `shared/references/test-requests.md`.
- Manifest/structure/restricted workflow-JS questions → `palbuilder-core`. Load other matching `palbuilder-*` skills when relevant.
- A "REPOSITORY PAL" note, or 0-byte files in a repository pal or under `.resources/` → `palbuilder-core/references/repository-pal.md`: those are not-downloaded placeholders, never empty content.

**Cross-file contracts must match exactly.** `c:list` names, payload keys, actions, fragment keys, EL, and `ajax-target` values must agree with their real producers/targets.

## Verify claims

Use PalSync's deterministic/server/runtime checks for the behavior you changed. Compile/validation success is not runtime/render evidence. Do not claim UI state, saved data, or completed behavior that a tool did not actually observe.

## Browsers

Never launch the user's installed Chrome/Edge/Chromium against its default profile: its SSO/policy extensions re-authenticate in the background, fail, and lock the user out of JumpCloud. To screenshot or exercise a pal use `pal_screenshot` / `pal_exercise`; for an icon, `palsync icon`. If you must run a browser from a shell, pass BOTH `--user-data-dir=<fresh temp dir>` and `--disable-extensions` (a PreToolUse hook blocks the command otherwise).
