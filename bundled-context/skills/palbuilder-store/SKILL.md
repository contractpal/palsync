---
name: palbuilder-store
description: "Load whenever the user says 'store' (store settings, publish to the store, store icon/logo/details). Runs a step-by-step wizard for storeSettings and its images and details fragment."
---

# Pal Store Settings

In this project "store" always means the cloud-level app store. Any request mentioning the store
("work on store settings", "publish this to the store", "make the store logo") is this skill.

A pal is publishable when `pal.json` has a top-level `storeSettings` object (server class
`StoreSettings`). It is **not** `pal.getSettings()` (runtime config, `palbuilder-data`), and not
`readme`, `releaseNotes`, `consoleSettings` or `secureFields`.

The server validates it on every pal validate and deploy (`ValidateStore`). The rules below are what
it enforces; the wizard only offers choices that satisfy them.

## Run it as a wizard

Walk the user through the setup **one step at a time**. Never print the whole question list.

- Label every step **"Step X of Y"** with a short title. Work out Y first from the steps that apply
  (skipped steps don't count). If an answer adds or removes steps (Complete + template adds a
  logo), say so and give the new Y.
- Group related questions into one step. Ask a step, wait for the answer, then go on.
- Where several options can apply, make it a **checkbox** question and let the user tick the ones
  they want. Where only one can apply, make it single choice with a recommended default first.
- Fill options with real values from this pal (its name, its workflows, the server's category
  list), never placeholders. Offer only combinations the rules allow.
- Free text (name, description, phone…) is asked as "use this default, or type your own".
- Claude Code: use `AskUserQuestion`, one step per call (up to 4 related questions; 2–4 options
  each; `header` = `Step 2 of 7`; the question text starts with the step title; `multiSelect: true`
  for checkbox questions). Mark the default "(Recommended)" and list it first. "Other" is added
  automatically for typed answers. Any other harness: plain text with the same shape, using
  `[ ]` boxes for checkbox steps and lettered options for single choice, and stop until they reply.
- If `storeSettings` already exists, start with **Step 1: Review**. Show the current values in a
  few lines, then ask with checkboxes which groups to change, and run only those steps. An existing
  valid value is kept unless they tick it.

### The steps

1. **Listing.** Name, publisher, description (≤ 255; stay under 135 for the PalBuilder dialog).
   Defaults: `layout.name`, the existing publisher, `layout.description`. One question each.
2. **How it installs.** One single-choice question over the **valid** audience/install/upgrade
   combinations for this pal (table below), one option per combination. Setting this fixes
   `audience`, `installType`, `upgradeType` and `versioned` together, so they can never disagree.
3. **Workflows.** Installer and patch, each single choice from the pal's eligible workflows plus
   "None". Skip installer entirely for `Repository`/`Complete` (not allowed). Require it for
   `Subscription`. Patch lists only console-system (type 11) workflows. "None" means the key is
   left out of `storeSettings` (never `""`).
4. **Options** (checkboxes): Private invite · Trial period · Template (Complete only) · Global
   template (only if Template is ticked). If Trial is ticked, follow up for the days (0–365).
5. **Categories and industries** (checkboxes, up to 3 of each), from the server's lists. Defaults
   are Accounting, Human Resources, Legal, Sales and Education, Finance, Health Care,
   Manufacturing, Real Estate; a cloud may define others. A question holds at most 4 options, so
   split a longer list across two questions in the same step. Anything outside the list passes
   validation but won't match the store's filters.
6. **Publisher contact** (checkboxes): Email · Phone · Website, then ask for each ticked one. For
   `Complete`, email and phone are required, so they are pre-ticked and can't be unticked.
7. **Details page.** Single choice: write it from the pal's description (recommended) / use an
   existing `palTypeStore` fragment / the user types the text. See "Details fragment".
8. **Images.** Checkbox: which of Icon · Logo · Template logo to create or replace (list only what
   applies; flag any that already exist at the right size and leave them unticked). Then one step
   per ticked image: pick a concept, preview, confirm. See "Store images".
9. **Review and apply.** Show the final `storeSettings` as a short table and check it against the
   checklist. Single choice: Apply / Change something (then go back to that step). On Apply, write
   `pal.json` (omitting every unset optional string, and deleting any that exist as `""`), run
   `pal_validate`, report any store errors, and offer `pal_push`.

## Fields

```json
"storeSettings": {
  "name": "Esign Express", "publisher": "Nimblewire Store",
  "description": "One-sentence summary.", "detailFragment": "details.html",
  "icon": "store-icon.png", "logo": "store-logo.png",
  "audience": "Enterprise", "installType": "Linked", "upgradeType": "Automatic",
  "versioned": false, "installer": "console.js", "patch": "system/patch.js",
  "privateInvite": false, "trialPeriod": 0, "template": false, "globalTemplate": false,
  "category1": "Legal", "industry1": "Finance",
  "publisherEmail": "support@example.com", "publisherPhone": "(555) 555-0100",
  "publisherWeb": "https://example.com"
}
```

Field names are the server's. The sample is from an exported `.pal` (XML). Keep whatever types and
extra keys a `pal_pull` brings into `pal.json` and edit values in place.

**Unset optional strings are omitted, never `""`.** Optional string fields are `installer`, `patch`,
`templateLogo`, `category1`–`3`, `industry1`–`3`, `publisherEmail`, `publisherPhone` and
`publisherWeb`. When the user has no value for one (picked "None", unticked it, cleared it, or
turned `template` off), leave the key out of `storeSettings`, and delete the key if it is already
there. This is how PalBuilder itself saves them (an empty selection becomes null and the key is not
written). It matters most for the two workflows: the server validates `installer` and `patch`
whenever the key is non-null, and `""` is non-null, so `"patch": ""` produces "Missing patch
workflow" (seen on a live push) and `"installer": ""` produces "Missing installer workflow". The
other optional strings tolerate `""` but are omitted for consistency. Required strings are never
empty, and booleans and `trialPeriod` are always written. If there is no pulled
store pal to copy from, don't assume the JSON types of `versioned`, `trialPeriod` or the flags
without telling the user.

| Field | Rule |
|---|---|
| `name` | Required, ≤ 64. |
| `description` | Required, ≤ 255. |
| `publisher` | Required, ≤ 50. |
| `detailFragment` | Required, ≤ 50. An existing Fragment with `palType` `palTypeStore`. |
| `icon` | Required, ≤ 50. An existing `Image`, 56×56. |
| `logo` | Required, ≤ 50. An existing `Image`, 275×80. |
| `audience` / `installType` / `upgradeType` | All required. See the combinations table. |
| `versioned` | `true` only for `Linked` + `Manual`. |
| `installer` | Optional, ≤ 50. Console (7), transaction or console-system (11) workflow. |
| `patch` | Optional, ≤ 255. A console-system workflow (type 11). Subfolders are fine. |
| `trialPeriod` | Integer days 0–365. |
| `privateInvite`, `template`, `globalTemplate` | Booleans, default false. Template flags only for `Complete`; `globalTemplate` needs `template`. |
| `templateLogo` | Required only when `template` is true. `Image`, 180×125. |
| `category1`–`3`, `industry1`–`3` | Optional, ≤ 30 each. |
| `publisherEmail`, `publisherPhone` | Valid format when present. Required for `Complete`. |
| `publisherWeb` | Optional; starts with `http://` or `https://`. |

Image sizes aren't checked by the validator, but the PalBuilder dialog only offers exact-size
images. `detailFragment`, `icon`, `logo` and `templateLogo` should sit at the top level of their
folder (no `/`), as the dialog lists only those.

## Valid combinations (Step 2)

Offer only the rows that fit the pal.

| Option | audience | installType | upgradeType | versioned | Extra requirements |
|---|---|---|---|---|---|
| Linked, auto-updating | Enterprise | Linked | Automatic | false | No `layout.properties`, console `packetProperties` or `properties` (use a `Data` object and an installer) |
| Linked, manual versions | Enterprise | Linked | Manual | true | Same as above |
| Complete copy | Enterprise | Complete | Manual | false | Publisher email and phone; no installer |
| Personal subscription | Personal | Subscription | Automatic | false | A `consoleWorkflow`; an installer |
| Repository | Enterprise | Repository | Automatic | false | Repository pals only (`palbuilder-core/references/repository-pal.md`); no datasets or dataviews; no installer |

A repository pal can only choose Repository; every other pal can't. Hide Linked options if the pal
has the properties listed above. Other combinations are rejected. Also: a pal referencing a store
repository needs it enabled, and the activation key must allow the store.

**After installs exist,** a redeploy can't change `audience`, `installType` or `upgradeType`, except
a `Linked` pal switching between `Manual` and `Automatic`. In Step 1 (Review), warn about this
before offering to change them.

## Details fragment (Step 7)

`detailFragment` names a fragment with `palType` `palTypeStore`. It is a short block of XHTML
shown on the store listing:

```html
<div xmlns:c="contractpal">
Plain text describing the app, a paragraph or two.<br/>
</div>
```

Write it to `fragments/details.html` and register it with an entry like the images use:

```json
{ "string": "details.html",
  "Fragment": { "content": "", "contentType": "text/html", "filename": "details.html", "palType": "palTypeStore" } }
```

then set `storeSettings.detailFragment` to `details.html`. Write the text from the pal's real
description and purpose, then show it to the user and ask for changes. Don't invent features. Run
`pal_validate` afterwards; it is the check that the fragment is accepted as a store fragment.

## Store images (Step 8)

`icon` 56×56, `logo` 275×80, `templateLogo` 180×125. Create them with `palsync store-image`, never
by hand. The user decides how they look; never pick a design and push it. These are not the
console icon (`consoleSettings`, 48×48, `console-icon` skill). A pal usually needs both.

Per ticked image, in its own step:

1. **Concept.** Single choice: three distinct concepts from the pal's name and purpose, plus
   "Describe your own" and "Use my own image (give the path)". The logo is wide, so concepts can be
   a wordmark with or without a small symbol; the icon is a single symbol or monogram. Say each
   concept in concrete words ("navy tile with a white pen nib").
2. **Draw** one SVG per concept to `assets/store-<kind>-<letter>.svg` with the matching `viewBox`
   (`0 0 56 56`, `0 0 275 80`, `0 0 180 125`). One dominant element, the user's colors (else the
   pal's `styles/styles.css`, else deep navy `#1f3a5f` with white), no fine detail. Store listings
   show these on light and dark backgrounds, so keep a solid tile or enough contrast for both. A
   user's own file is used as-is, scaled to fit and centered.
3. **Preview.**

   ```bash
   palsync store-image icon --preview assets/store-icon-a.svg assets/store-icon-b.svg assets/store-icon-c.svg
   ```

   Writes `assets/store-icon-preview.png` (each candidate at actual size on light and dark) and
   registers nothing. View it yourself, give the user the path, and ask which to use or what to
   change (single choice: A / B / C / Change something). Revise and preview again until chosen.
4. **Register.**

   ```bash
   palsync store-image icon assets/store-icon-b.svg
   palsync store-image logo assets/store-logo-a.svg
   palsync store-image template assets/store-template-a.svg   # only when template is true
   ```

   Each fits the source to the exact size as a PNG (`images/store-icon.png`, `store-logo.png`,
   `store-template-logo.png`), adds one `Image` entry (no duplicates) and sets
   `storeSettings.icon` / `logo` / `templateLogo`. Re-running is safe. If `pal.json` has no
   `storeSettings` yet, the image is still created and the command says so; the command never
   creates a partial object (it would fail validation). Write the settings from the earlier steps
   first, then register the images.

## Checklist (Step 9)

1. Required fields non-empty and within length: `name`, `description`, `publisher`,
   `detailFragment`, `icon`, `logo`, `audience`, `installType`, `upgradeType`.
2. `detailFragment` exists with `palType` `palTypeStore`.
3. `icon`, `logo` (and `templateLogo` if `template`) exist in `images` at the right size.
4. `installer` and `patch`, if set, exist with the right `workflowType`. If not set, the keys are
   absent. No optional string is `""`.
5. The audience / install / upgrade / `versioned` combination is a row in the table above.
6. `installer` set for `Subscription`, absent for `Repository` and `Complete`.
7. `Complete` has publisher email and phone.
8. `pal_validate`, then `pal_push`. The server's store errors are the final word.

## Known quirks

- **Omitting a key is the supported way to say "none"** (see "Unset optional strings"). The server
  tolerates a missing key everywhere: validator, store save, global template list, and the
  install-time patch run (which treats null and empty alike). If a push ever rejects a missing
  optional key, tell the user and record the exact message here.

- Comments in the server's `StoreSettings.java` are stale in places (web URL "http only", `patch`
  ≤ 50). The validator code is what runs.
- Without an `installer`, the store doesn't take the user into the pal after install.
