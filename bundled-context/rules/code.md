---
paths:
  - "pages/**"
  - "fragments/**"
  - "scripts/**"
  - "styles/**"
  - "workflows/**"
---

## Work narrowly

Make the smallest change that satisfies the request, and leave the code you touch no worse: reuse existing Pal code and platform capabilities before adding abstractions; never fork a near-duplicate of an existing fragment, function, or class. Do not reformat or improve unrelated code. If the touched area fights the change, do a small behavior-preserving refactor first instead of working around it. Business-rule ambiguity is a reason to ask, not to guess.

Comments say *why*, not *what*: a non-obvious rule, invariant, security or data-integrity concern, or PalBuilder workaround, in 1–2 lines (≤120 chars). Prefer a clearer name over a comment. Never narrate code, your edits, or change history. When you change code, update or delete comments it made wrong.

**Workflow JS uses a restricted engine.** Read `palbuilder-core/references/es3-cheatsheet.md`; `pal_validate` catches confirmed breakers, not every unsupported construct.
