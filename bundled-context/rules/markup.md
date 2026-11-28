---
paths:
  - "pages/**"
  - "fragments/**"
  - "scripts/**"
---

## PalBuilder markup rules

Routing-level reminders; details and examples live in `palbuilder-frontend` and the PalSync validators.

1. **Frontend markup is strict XHTML.** Self-close void elements. Keep raw script/style bodies unescaped, and do not put `${...}` template syntax in inline page scripts.
2. **Use only documented `c:` attributes.** Check `palbuilder-frontend` / its tag reference before using an unfamiliar attribute.
3. **Fragments cannot contain `<script>`.** Put client JS in `scripts/*.js`, load it from the page, and do not rely on `DOMContentLoaded` for AJAX-loaded fragments.
4. **Prefer PalBuilder `c:` actions for server calls.** Do not use `fetch`/ClientPal unless the platform-native route genuinely cannot do the job.
5. **`c:a` is for PalBuilder actions, not `onclick`.** Use `action=` for server behavior and plain HTML elements for JS-only behavior.
6. **Fragment field submission uses `c:a action=...`, not `<form>` or `href="?action=..."`.**
7. **Destructive `c:a` actions should carry `confirm="..."`.** The validator warns on likely destructive actions; verify ambiguous cases instead of treating every `remove*` action as destructive.
