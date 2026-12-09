---
name: palbuilder-browser-js
description: "Load before writing or changing browser scripts (scripts/*.js, page <script type=\"module\">): ES-module structure, main entry, manager modules, appReady. Not for workflow JS."
---

# CloudPiston Pal — Browser JavaScript

**Scope: browser scripts only** — `scripts/*.js` and page `<script type="module">`. Workflow `.js`
runs on a restricted server engine: never use modules, `import`/`export`, or `let`/`const` there
(`palbuilder-core/references/es3-cheatsheet.md`). Load scripts from a page, never a fragment;
fragments reject `<script>`.

The team maintains this code by hand. Write browser JS a developer can read, trace, and change
without an AI: small ES modules, one job each, plain names, explicit exports.

## When to use browser JS

Use the platform first (`palbuilder-frontend`). Browser JS is for browser-only behavior.

| Need | Use |
|---|---|
| Render server data, insert a fragment, show/hide by state | `c:` tags, EL, `c:if`/`c:choose`, `c:fragment` |
| Submit or call the server | `c:a action="..."` or another documented action tag — never `fetch` or ClientPal |
| Modal, toast, loading, validation, paging | CPResource (`palbuilder-frontend/references/cpresource.md`) |
| DOM interaction, `history`, WebSocket client, browser notifications, third-party widget setup | Browser JS module |

If a pal already has browser JS, keep its entry module, file layout, and event names. Extend
that structure; do not add a second one.

## Rules

1. **ES modules only.** Load with `<script type="module">`. No IIFEs, no global `var` soup,
   no minified or dense single-file scripts, no jQuery-style `$` helper layers.
2. **One main entry module per page context** (e.g. `scripts/app-main.js`, `scripts/auth-main.js`).
   It imports the modules the page needs, defines page-wide globals, runs `init` on load, and
   signals readiness (`window.appIsReady` + `appReady` event).
3. **One responsibility per module.** Name feature modules for their job, usually managers:
   `historyManager.js`, `websocketManager.js`, `notificationManager.js`, `listsUI.js`.
4. **Local by default.** Module scope is private. Helpers and state stay unexported.
5. **Explicit exports.** Export one small public object (or the few functions callers need).
   No `export *`, no default-export grab bags.
6. **`window` only in the main module, only when needed.** Attach a module to `window` only when
   workflow-emitted code or inline markup must call it. Modules import each other; they never
   read each other through `window`.
7. **Readable over clever.** Full descriptive names (`selectedRowId`, not `sr`), short functions,
   early returns, no chained one-liners or nested ternaries. Comments say *why*, not *what*.

## Layout

```
scripts/
  app-main.js               entry: imports, globals, init, appReady
  managers/
    historyManager.js
    websocketManager.js
    notificationManager.js
  ui/
    listsUI.js
```

Follow the pal's existing folder names if it has them.

## Main entry module

```js
// scripts/app-main.js
import { historyManager } from "./managers/historyManager.js";
import { notificationManager } from "./managers/notificationManager.js";
import { listsUI } from "./ui/listsUI.js";

// Workflow-emitted code calls these, so they need global scope.
window.notificationManager = notificationManager;
window.listsUI = listsUI;

function init() {
    historyManager.start();
    listsUI.bindEvents();
}

init();
window.appIsReady = true;
window.dispatchEvent(new CustomEvent("appReady"));
```

```html
<script type="module" src="../Scripts/app-main.js"></script>
```

Event names are case-sensitive. Keep `appReady` (or the name the pal already uses) identical in
the main module and in every listener, including the workflow helper below.

## Manager module

```js
// scripts/managers/notificationManager.js
const DEFAULT_TIMEOUT_MS = 5000;
let permissionGranted = false;

export const notificationManager = { requestPermission, show };

async function requestPermission() {
    const result = await Notification.requestPermission();
    permissionGranted = result === "granted";
    return permissionGranted;
}

function show(title, body) {
    if (!permissionGranted) {
        return;
    }
    const notification = new Notification(title, { body });
    setTimeout(() => notification.close(), DEFAULT_TIMEOUT_MS);
}
```

`DEFAULT_TIMEOUT_MS` and `permissionGranted` are private. Only `notificationManager` is public.

For one-time listeners on globals (`window`, `history`, document delegation), use the pal's
existing guard or a single-install flag in the owning module, so reinitialization cannot add
duplicate listeners.

## Workflow-emitted browser code

Modules load asynchronously, so workflow-generated JS can run before the main module has set its
`window` exports. When a pal already needs this integration, its workflow helper defers the code
until the main module is ready:

```js
function runJS(js) {
    payload.addJavascript(
        "if(window.appIsReady){" + js + "}" +
        "else{window.addEventListener('appReady', () => {" + js + "});}"
    );
}
```

This is synchronization for browser-only behavior, not a server transport. Keep emitted strings
to one call, e.g. `runJS("listsUI.refresh()")`; put the logic in the module.

## After AJAX fragment insertion

A newly inserted fragment does not fire `DOMContentLoaded`. Put its setup in a page-loaded module
and call that module's exported initializer after the platform action returns:

```js
// scripts/ui/generalUI.js
export const generalUI = { initDropdowns };

function initDropdowns() {
    document.querySelectorAll('[data-bs-toggle="dropdown"]').forEach((element) => {
        new bootstrap.Dropdown(element);
    });
}
```

Use this only for widgets the pal actually loads. Do not assume Bootstrap, its globals, or a
folder layout exists in every pal.

## Inline page scripts

Avoid them. EL processes `${...}` inside page `<script>` blocks, so template literals collide
with EL (`palbuilder-frontend/references/platform-facts.md`). Put code in a module file.
