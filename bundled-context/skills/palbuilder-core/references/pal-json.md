# pal.json — The Pal Manifest

`pal.json` is the manifest of every pal — the JSON representation of the `.pal` XML export.
It registers workflows, pages, fragments, resources, folders, and pal-level configuration.
It is JSON, not workflow JS — normal object/array literals are fine here.

> **What's in this reference:** the structure of `pal.json`, the `layout` block that registers
> default workflows, the full `workflowType` table (all 10 values), library `workflowContext`
> values, and the `folders` registration pattern.
>
> Specific workflow-type usage patterns (writing a job, writing a transaction handler) live in
> `palbuilder-workflow`. App-store publishing (`storeSettings`) lives in `palbuilder-store`; runtime pal settings and
> server-side HTTP live in `palbuilder-data`.

---

## Overall Shape

`pal.json` is a single object with these top-level keys (present in the example pal):

```
{
  "layout":         { ...pal-level config and default workflow registrations... },
  "documents":      { "entry": [ ...Document entries... ] },
  "emails":         { "entry": [ ...Email entries... ] },
  "images":         { "entry": [ ...Image entries... ] },
  "pages":          { "entry": [ ...Page entries... ] },
  "fragments":      { "entry": [ ...Fragment entries... ] },
  "styles":         { "entry": [ ...Style (CSS) entries... ] },
  "wizards":        { "entry": [ ...Wizard entries... ] },
  "workflows":      { "entry": [ ...Workflow entries (server-side JS)... ] },
  "scripts":        { "entry": [ ...Script entries (client-side JS)... ] },
  "fonts":          [ ... ],
  "datasets":       { "entry": [ ...dataset schemas... ] },
  "dataviews":      { "entry": [ ...dataview definitions... ] },
  "data":           { "entry": [ ...named key/value data bundles... ] },
  "datalists":      { "entry": [ ...static tabular data... ] },
  "attachments":    [ ...binary attachments... ],
  "automatedScripts":     [ ... ],
  "mobileConfigurations": [ ... ],
  "desktopBindings":      [ ...desktop binding entries, see below... ],
  "consoleSettings":      { "desktopImage": "48x48.png", "desktopLabel": "..." },
  "folders":        [ ...folder registrations... ],
  "trashCan":       [ ... ],
  "releaseNotes":   [ ... ],
  "secureFields":   [ ... ]
}
```

Empty sections may serialize as `""` rather than `[]` — that's a serialization artifact of the
XML → JSON conversion, not a bug.

Each entry (except in `layout` and `folders`) follows the pattern
`{ "string": "<filename>", "<Type>": { ...fields... } }`. For file-backed sections (pages,
fragments, styles, scripts, workflows, images, emails, attachments, wizards) `string` MUST be
the exact category-relative filename, extension included — push reads the file at
`<folder>/<string>` and injects its content through the `<Type>` wrapper, so an extensionless
`string` or a flat `{ "string", "filename" }` entry with no `<Type>` object ships nothing.
`<Type>` matches the section (`Workflow`, `Page`,
`Fragment`, `Document`, `Email`, `Style`, `Dataset`, `Dataview`, `Data`, `DataList`,
`Attachment`, `Image`, `Wizard`).

**`filename` path-prefix rule:** for ALL file-backed sections, `filename` is the exact
category-relative filename — the same contract as `string`, never prefixed with the category
folder. Subfolder paths are allowed (`"ux/exchanges.js"`). A value repeating its own
category folder (e.g. `"styles/styles.css"`) is WRONG: in `filename` it makes PalBuilder
register a redundant nested folder (Styles → styles → styles.css, observed live 2026-08); in
`string` it makes push look for `styles/styles/styles.css` on disk, which does not exist, so
the file is silently skipped and never ships. `workflows` and `fragments` are additionally
resolved by the platform's internal name registry (`layout.consoleWorkflow`,
`switchToWorkflow`, `<c:fragment name=>`, `getAjaxFragment`) — a prefixed value there pushes
fine but breaks at runtime ("Invalid workflow" / silently-empty fragment), and the validator
errors on it. `pages` use the unprefixed filename (`"console.html"`). Every fragment entry
MUST include `Fragment.filename` — the server rejects the whole save without it.

A `Wizard` entry has just `content`/`contentType`/`filename` — no `palType`, no
`workflowType`. Content is base64-encoded XHTML following the `<dialogs>`/`<dialog>` schema at
https://secure.cloudpiston.com/cpal/cp-api/transaction/misc.html#wizards (see
`pal-structure.md`). Wizards are creatable via push, same as pages/fragments/scripts.

### Quick reference — named entry shapes

| Section | Serialized entry body | Runtime read |
|---|---|---|
| `datasets.entry` | `{ "string":"items", "Dataset": { "name":"items", "fields": { "DatasetField": [...] } } }` | `pal.getDataSet("items")` |
| `dataviews.entry` | `{ "string":"directory", "Dataview": { "name":"directory", ... } }` | `pal.getDataView("directory")` |
| `data.entry` | `{ "string":"siteConfig", "Data": { "name":"siteConfig", "values": { "entry": [...] } } }` | `pal.getData("siteConfig")` |
| `datalists.entry` | `{ "string":"offices", "DataList": { "name":"offices", "cols": {...}, "recs": {...} } }` | `pal.getDataList("offices")` |
| `desktopBindings` | `{ "string":"equipment", "DesktopBinding": { "name":"Equipment", "icon":"bi-box-seam" } }` | Desktop binding (not the console icon) |

### Dataset field-object shape

Dataset columns must use the serialized `fields.DatasetField` wrapper and the canonical
`fieldName`/`fieldType` keys:

```json
{
  "datasets": {
    "entry": [{
      "string": "equipment",
      "Dataset": {
        "name": "equipment",
        "freeform": true,
        "fields": {
          "DatasetField": [
            { "fieldName": "equipmentId", "fieldType": "Primary key" },
            { "fieldName": "name", "fieldType": "String", "fieldSize": 100, "notNull": true, "notEmpty": true },
            { "fieldName": "status", "fieldType": "String", "fieldSize": 20, "indexed": true, "defaultValue": "available" }
          ]
        }
      }
    }]
  }
}
```

**Do not guess this shape:** fields nest under `fields.DatasetField`; a bare `fields: []` is
wrong. Each field uses `fieldName` and `fieldType`, **not** `name` and `type`. Every dataset needs a
field whose `fieldType` is `"Primary key"`.

The authoritative `fieldType` values from `com/contractpal/pal/DatasetField.java` are:
`String`, `Text`, `Medium text`, `Char`, `Date`, `DateOnly`, `DateTimeMS`, `Boolean`,
`Tiny integer`, `Small integer`, `Medium integer`, `Number`, `Big Number`,
`Tiny unsigned integer`, `Small unsigned integer`, `Medium unsigned integer`, `Unsigned integer`,
`Big unsigned integer`, `Decimal`, `Encrypted`, `File`, `File Encrypted`, `Remote File`,
`Remote File Encrypted`, `Primary key`, `Pal id`, `Transaction id`, `Profile id`,
`Pal id auto populate`, `Transaction id auto populate`, and `Profile id auto populate`.

`dataviews` are PalBuilder-provisioned: no tool creates or destroys them, and push only preserves
existing entries; create a new dataview in PalBuilder first. Datasets are defined inline in
`datasets.entry` and provisioned with `pal_sync_datasets` (see `palbuilder-data`). For `data` and
`datalists`, use `pal_data_set`/`pal_data_delete` and `pal_datalist_set`/`pal_datalist_delete` to
create, update, or delete entries locally (then `push` to send them) — don't hand-edit those
manifest sections. The examples below are the exact serialized shapes you will see in a
pulled/exported pal. Runtime DataViews are a separate case: `pal.createDataViewBuilder(true)`
constructs a view in workflow code without a manifest entry.

---

## The `layout` Block

`layout` is the pal-level config header. Key fields:

| Field | Purpose |
|---|---|
| `name`, `category`, `description` | Pal identity metadata |
| `exportDate` | Timestamp of the export |
| `transactionWorkflow` | Path to the default `workflowType: 2` workflow |
| `systemWorkflow` | Path to the default `workflowType: 3` (transaction system) workflow |
| `webServiceWorkflow` | Path to the default `workflowType: 5` (transaction webservice) workflow |
| `consoleWorkflow` | Path to the default `workflowType: 7` (console) workflow |
| `webWorkflow` | Path to the default `workflowType: 9` (web) workflow |
| `consoleSystemWorkflow` | Path to the default `workflowType: 11` (console system) workflow |
| `consoleWebServiceWorkflow` | Path to the default `workflowType: 12` (console webservice) workflow |
| `userWebServiceWorkflow` | Path to the default `workflowType: 14` (user webservice) workflow |
| `tunnelServiceWorkflow` | Path to the default `workflowType: 15` (tunnel) workflow |
| `errorPage` | Path to the page that renders on error (e.g., `other/error.html`) |
| `robotsPage` | Path to the `robots.txt` page (`palType: palTypeRobots`) |
| `inheritanceEnabled` | Whether this pal inherits from a parent pal |
| `inheritConsole`, `inheritWeb`, `inheritTransaction`, `inheritUser` | Per-context inheritance flags |
| `properties` | Pal-level metadata (often empty) |
| `roles` | Role names registered on the pal for document signatures. **Shape is `{ "string": ["signer", "approver"] }` — the same wrapper convention as `DataList.cols`/`DatasetIndex.columns`/`Data.values.entry` — not a bare array.** `""` when empty. A bare JS array (`roles: ["signer"]`) LOOKS like it pushes fine (`pal_push` reports `ok:true`) but silently fails to save: it serializes to repeated top-level `<roles>` XML elements instead of one `<roles>` wrapper containing `<string>` children, so the server's deserializer sees nothing, the "no roles associated" warning still fires in that same push response, and the next pull shows `roles` reset back to `""`. Use the wrapped shape and it round-trips correctly. |
| `auditDocumentView` | Auditing flag |
| `workflowVersion` | Workflow schema version |
| `consoleControlled` | Whether the pal has a console app registered. **`false` + `transactionWorkflow` set is a valid, complete shape** — a transaction-only pal with no console at all, entered directly via the transaction workflow. Console orchestration (see `palbuilder-workflow/references/console.md`/`transaction.md`) is one common pattern, not a requirement. |
| `mobileAccessType`, `groupAccessOnly` | Access-control flags |
| `loginPage`, `mobileLoginPage` | Path to the login page (default / mobile-specific) |

**There is no `layout` field for a console pal's desktop label or icon.** A pal works in the
console with none set — `consoleWorkflow` alone makes it reachable. `consoleTemplate`,
`consoleDesktopLabel`, `consoleDesktopImage` are not real fields. The console icon and label are
the top-level `consoleSettings` object below; load the `console-icon` skill to set them.

---

## `consoleSettings` — console desktop icon and label

Top-level object (server class `ConsoleSettings`), serialized as `<consoleSettings>`:

```json
"consoleSettings": { "desktopImage": "48x48.png", "desktopLabel": "Project Tracker" }
```

`desktopImage` names a registered `Image` entry that must be exactly 48×48; `desktopLabel` is plain
text (no HTML). Preserve any other keys a pull brings in. Use the `console-icon` skill
(`palsync icon`) rather than editing these by hand.

## `desktopBindings` — desktop bindings (rarely needed)

A separate mechanism from `consoleSettings`: `DesktopBinding` entries with features/resources.
**Most pals don't have one and don't need one** — omit this section unless the spec explicitly
asks for a desktop binding. It does not set the console icon or label.

```json
"desktopBindings": [
  { "string": "<name>", "DesktopBinding": { "name": "Equipment", "icon": "bi-box-seam" } }
]
```

Same `{ "string", "<Type>" }` wrapper as every other section. `DesktopBinding` has exactly two
fields worth setting: `name` (the tile label) and `icon`. `DesktopLabel`/`DesktopImage`/`consoleLabel`/`consoleImage`
are not `DesktopBinding` fields — the console icon/label are `consoleSettings.desktopImage`/`desktopLabel`.

---

## `data` — pal-level key/value data

A named `Data` object stores public configuration values read with `pal.getData("name")`. It is
not a secret store. The serialized `values.entry` collection contains one two-item `string` array
per key/value pair:

```json
"data": {
  "entry": [
    {
      "string": "siteConfig",
      "Data": {
        "name": "siteConfig",
        "values": {
          "entry": [
            { "string": ["companyName", "Acme Rentals"] },
            { "string": ["supportEmail", "help@acme.example"] },
            { "string": ["directoryPageSize", "25"] }
          ]
        }
      }
    }
  ]
}
```

The field is `values`, not a newline-delimited `data` string. Keep the wrapper `string` and
`Data.name` identical. See `palbuilder-data/references/payloads.md` for runtime access.

**Create/update/delete a `Data` entry with `pal_data_set` / `pal_data_delete`** — the palsync MCP
builds this exact shape from a plain `{ key: value }` object, so you never hand-write
`values.entry[].string`. Don't add or edit entries in this manifest section by hand.

---

## `datalists` — pal-level static tabular data

A named `DataList` stores fixed shared rows read with `pal.getDataList("name")`. The vendored
PalBuilder contract serializes column names under `cols.string` and rows under
`recs["string-array"][].string`:

```json
"datalists": {
  "entry": [
    {
      "string": "offices",
      "DataList": {
        "name": "offices",
        "cols": {
          "string": ["officeCode", "city", "timezone"]
        },
        "recs": {
          "string-array": [
            { "string": ["SLC", "Salt Lake City", "America/Denver"] },
            { "string": ["DEN", "Denver", "America/Denver"] }
          ]
        }
      }
    }
  ]
}
```

Every row must have exactly one cell per column. The serialized fields are `cols` and `recs`, not
the tempting guesses `columns`, `records`, or `fields`. Keep the wrapper `string` and
`DataList.name` identical.

**Create/update/delete a `DataList` entry with `pal_datalist_set` / `pal_datalist_delete`** — pass
plain `columns`/`rows` arrays and the MCP serializes the `cols.string` / `recs["string-array"]`
shape for you. Don't add or edit entries in this manifest section by hand.

**Every entry in `layout` that names a workflow file is a *default* registration** — the
platform's fallback for that workflow type. Other workflow files of the same type can exist and
be called explicitly (e.g., `c.switchToWorkflow("<name>", <action>)`) without appearing here.

---

## `workflowType` — The Full Table

Every workflow entry has a `workflowType` number. This number is **authoritative** — the file's
name and folder are conventions; the type is truth.

| Type | Name | Description | Entry point / trigger |
|---|---|---|---|
| **2** | **transaction** | Authenticated user/profile, browser-based. Primary use is accessing and interacting with a **Transaction Packet**. | Browser request; `run(controller)` |
| **3** | **transaction system** | **AVOID.** Developers should not use this engine. Use console system (11) instead, and pass the transaction ID to it. | (deprecated in practice) |
| **4** | **library** | A repository of functions included into other workflows via `//@include("path/to/lib");`. Has a `workflowContext` declaring which workflow type it targets. Not directly invoked. | Included, not invoked |
| **5** | **transaction webservice** | Non-user, web-service based. Accessed through a webservice account and the REST or SOAP API. Works with a specific Transaction Packet. | REST / SOAP API call |
| **7** | **console** | Authenticated user/profile, browser-based. The default engine for logged-in pal UIs. | Browser request; `run(controller)` |
| **9** | **web** | Exposed to the **open internet**, usually browser-based. The user, if any, is **non-authenticated**. | Public browser request; `run(controller)` |
| **11** | **console system** | Non-user, daemon-based. Accessed through `JobManager` — jobs are created and scheduled, not user-triggered. | `pal.getJobManager().createJob(...)`; entry reads `c.getJob()` |
| **12** | **console webservice** | Non-user, web-service based. Accessed through a webservice account and the REST or SOAP API. | REST / SOAP API call |
| **14** | **user webservice** | Non-browser, web-service based. Authentication is tied to a specific profile. | REST / SOAP API call with profile auth |
| **15** | **tunnel** | Web-service based communication **between pals, enterprises, or clouds**. | Cross-pal / cross-enterprise call |

**Numbers 1, 6, 8, 10, and 13 are not currently defined** — do not use them.

### Which type is the default for what

- Interactive UI, logged-in → **7 (console)**
- Interactive UI, public / open web → **9 (web)**
- Transaction packet interaction, logged-in → **2 (transaction)**
- Background job / scheduled work → **11 (console system)** (also the recommended replacement for anything you'd have used 3 for)
- External API endpoint, no user → **12 (console webservice)** or **14 (user webservice)** if per-profile auth is required
- Cross-pal integration → **15 (tunnel)**
- Shared code across any of the above → **4 (library)**

---

## Library `workflowContext` Values

A library (`workflowType: 4`) declares which workflow context it targets via `workflowContext`.
The library is then included only into workflows of that type. Valid values:

| Context | Included by workflowType |
|---|---|
| `transaction` | 2 |
| `console` | 7 |
| `web` | 9 |
| `transaction system` | 3 |
| `transaction webservice` | 5 |
| `console system` | 11 |
| `console webservice` | 12 |
| `user` | 14 |
| `tunnel` | 15 |

Non-library workflows (types 2, 3, 5, 7, 9, 11, 12, 14, 15) may leave `workflowContext` empty
(`""`).

---

## Workflow Entries

Each workflow is registered like this:

```json
{
  "string": "libs/console_lib.js",
  "Workflow": {
    "filename": "libs/console_lib.js",
    "content": "<base64-encoded JS>",
    "contentType": "text/javascript",
    "digest": "<sha1 checksum>",
    "workflowContext": "console",
    "workflowType": 4
  }
}
```

Optional fields:

- **`palType`** — Some workflows carry a `palType` (e.g., `palTypeTransaction` on
  `defaults/default_tx.js` in the example pal). This associates the workflow with a UI context
  but does **not** override `workflowType`.
- **`workflowContext`** — Only meaningful for `workflowType: 4` (libraries). Empty string on
  non-library workflows.

---

## `folders` — Register Real Subfolders Only

The `folders` array registers each real subfolder inside a PalBuilder category. Every entry has
a `name` and a `folderType` matching the category. Do not register the top-level local workspace
buckets themselves (`pages`, `fragments`, `styles`, `scripts`, `workflows`, etc.); PalBuilder
already has those categories, and registering bucket names creates empty clutter folders.

```json
"folders": [
  { "name": "defaults",             "folderType": "Workflows" },
  { "name": "others",               "folderType": "Workflows" },
  { "name": "libs",                 "folderType": "Workflows" },
  { "name": "doc_folder",           "folderType": "Documents" },
  { "name": "doc_folder/level2",    "folderType": "Documents" },
  { "name": "other",                "folderType": "Pages" },
  { "name": "important",            "folderType": "Emails" },
  { "name": "themes",               "folderType": "Styles" },
  { "name": "moreFrags",            "folderType": "Fragments" },
  { "name": "onboarding",           "folderType": "Wizards" }
]
```

Rules:

- **Nested folders are declared explicitly.** `doc_folder/level2` is a separate entry from
  `doc_folder` — declaring the parent does NOT auto-register children.
- **A file at `libs/console_lib.js` requires the `libs` folder to exist in `folders`** with
  `folderType: Workflows`. Otherwise the runtime treats the folder as unregistered.
- **A file at `pages/console.html` does NOT require `{ "name": "pages", "folderType": "Pages" }`.**
  That entry is wrong: `pages` is the local bucket/category, not a PalBuilder subfolder.
- **`folderType` values** track category names, but **use singular Pascal-case**:
  `Workflows`, `Documents`, `Pages`, `Fragments`, `Emails`, `Styles`, `Wizards`. Match the
  casing exactly.

---

## Page / Fragment / Script / Style Entries — the `palType` field

Pages, fragments, scripts, and styles carry a `palType` field mapping the resource to a workflow
context. Full list of values in `SKILL.md`. Sample page entry:

```json
{
  "string": "web.html",
  "Page": {
    "filename": "web.html",
    "content": "<base64>",
    "contentType": "text/html",
    "palType": "palTypeWeb",
    "hideConsoleMenu": false
  }
}
```

A new console fragment must use the typed `Fragment` wrapper; a flat `{string, filename}`
entry is ignored by push:

```json
{
  "string": "equipment/list.html",
  "Fragment": {
    "name": "equipment/list",
    "filename": "equipment/list.html",
    "content": "",
    "contentType": "text/html",
    "palType": "palTypeConsole",
    "parseable": false
  }
}
```

Scripts and styles use the same typed-wrapper shape:

```json
{
  "string": "equipment.js",
  "Script": {
    "name": "equipment",
    "filename": "equipment.js",
    "content": "",
    "contentType": "text/javascript",
    "palType": "palTypeConsole",
    "bookmarks": ""
  }
}
```

```json
{
  "string": "equipment.css",
  "Style": {
    "name": "equipment",
    "filename": "equipment.css",
    "content": "",
    "contentType": "text/css",
    "palType": "palTypeConsole"
  }
}
```

Leave `content` empty for a new on-disk file; `pal_push` reads and base64-encodes the file.

Additional notes:

- **`hideConsoleMenu`** (pages) — if true, hides the console menu when this page renders.
- **`parseable`** (fragments) — whether the fragment content is server-parsed for `c:` tags.
- **`text`** (emails) — `true` for `text/plain` emails, `false` for HTML.

---

## Editing Rules

- **JSON syntax is strict.** Trailing commas, comments, or unquoted keys break the file.
- **Pulled `content` fields are base64-encoded.** Edit the decoded on-disk file, not this field;
  `pal_push` reads and base64-encodes the file. New entries keep `content` empty.
- **The `digest` field is a checksum** of encoded content. Do not hand-edit it; `pal_push`
  regenerates payload content from disk.
- **Order in arrays is preserved** but rarely load-bearing. Resources with load-order
  dependencies (e.g., certain scripts or styles) are the exception.
- **Don't remove a registered file's entry without removing all references** (workflow
  registrations in `layout`, `@include` calls, `<c:fragment name="…"/>` uses).
- **The `pal.json` on disk represents the pal.** Every entry in it exists in the running pal;
  every file in the running pal has a corresponding entry. Keep them in sync — an entry
  without content, or content without an entry, is a broken state.

---

## Common Pitfalls

- **Registering a new workflow requires a matching manifest entry AND file content.** Adding an
  entry without content, or content without an entry, produces a broken pal. Both go into
  `pal.json` in the same edit.
- **Saving `pal.json` does not validate workflow JS.** The manifest only registers files;
  broken workflow code still saves. Compile errors surface only when CloudPiston loads the
  workflow at runtime.
- **`workflowType` must match the file's entry point contract.** A file with a
  `run(controller)` function registered as `workflowType: 11` (console system) will not work —
  type 11 expects the JobManager to invoke it and to read `c.getJob()`, not a `run()` action
  switch.
- **`workflowContext` matters only for libraries.** Setting it on a non-library workflow is
  either ignored or causes confusion — leave it empty (`""`) on types 2, 3, 5, 7, 9, 11, 12,
  14, 15.
- **A misnamed library isn't a library.** In the example pal, `libs/tx_sys_lib.js` is registered
  as `workflowType: 3` — that makes it a transaction-system workflow, not a library, no matter
  what its name or folder suggests. When judging a file's role, read the type field.
