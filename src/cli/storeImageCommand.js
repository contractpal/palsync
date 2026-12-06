"use strict";
// `palsync store-image` — offline: create/register the images a pal's app-store listing needs.
// Server: StoreSettings.icon (56x56), logo (275x80), templateLogo (180x125); each names an `Image`
// in the pal. The PalBuilder dialog only offers images of exactly these sizes. Top-level
// `storeSettings` in pal.json. See the palbuilder-store skill.
const fs = require("fs");
const path = require("path");
const { pngSize, withBrowser, dataUrl, asArray, MIME } = require("./iconCommand");

const KINDS = {
    icon: { file: "store-icon.png", width: 56, height: 56, field: "icon" },
    logo: { file: "store-logo.png", width: 275, height: 80, field: "logo" },
    template: { file: "store-template-logo.png", width: 180, height: 125, field: "templateLogo" }
};

function parseArgs(args) {
    const o = { kind: null, sources: [], dir: process.cwd(), preview: false, out: null };
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "--dir") o.dir = path.resolve(args[++i] || "");
        else if (a === "--preview") o.preview = true;
        else if (a === "--out") o.out = args[++i];
        else if (a.startsWith("--")) throw new Error("Unknown flag for store-image: " + a);
        else if (!o.kind) o.kind = a;
        else o.sources.push(a);
    }
    if (!KINDS[o.kind]) throw new Error("store-image needs a kind: " + Object.keys(KINDS).join(" | "));
    if (!o.preview && o.sources.length > 1) throw new Error("store-image takes one source file (several only with --preview)");
    if (o.preview && !o.sources.length) throw new Error("--preview needs one or more candidate images");
    for (const src of o.sources) {
        if (!MIME[path.extname(src).toLowerCase()]) throw new Error("Unsupported image " + src + " (use " + Object.keys(MIME).join(", ") + ")");
    }
    return o;
}

// Any supported image -> exactly width x height PNG: scaled to fit (aspect kept), centered, transparent.
async function render(browser, file, { width, height }) {
    const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
    try {
        await page.setContent('<!doctype html><html><body style="margin:0;background:transparent">' +
            '<img src="' + dataUrl(file) + '" style="display:block;width:' + width + 'px;height:' + height + 'px;object-fit:contain"></body></html>');
        await page.evaluate(() => document.images[0].decode());
        return await page.screenshot({ omitBackground: true, type: "png", clip: { x: 0, y: 0, width, height } });
    } finally { await page.close(); }
}

// One contact sheet: each candidate's real render at actual size, on light and dark backgrounds
// (store listings show these on both), with the letter the user picks by.
async function preview(browser, sources, kind, out) {
    const cells = [];
    for (const src of sources) {
        const png = await render(browser, src, kind);
        const url = "data:image/png;base64," + png.toString("base64");
        cells.push('<div><div style="display:flex;gap:12px;align-items:center">' +
            '<span style="background:#fff;padding:8px;border:1px solid #ddd"><img src="' + url + '"></span>' +
            '<span style="background:#1f2937;padding:8px"><img src="' + url + '"></span></div>' +
            '<div style="margin-top:6px">' + String.fromCharCode(65 + cells.length) + ": " +
            path.basename(src).replace(/[<>&]/g, "") + " (" + kind.width + "x" + kind.height + ")</div></div>");
    }
    const page = await browser.newPage({ viewport: { width: Math.max(480, kind.width * 2 + 120), height: 200 } });
    await page.setContent('<!doctype html><html><body style="margin:0;padding:16px;display:flex;flex-direction:column;gap:24px;' +
        'background:#f4f4f5;font:14px sans-serif">' + cells.join("") + '</body></html>');
    await page.evaluate(() => Promise.all([...document.images].map(i => i.decode())));
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, await page.screenshot({ fullPage: true }));
}

// Mutates manifest; returns human-readable changes (empty when already registered). The
// storeSettings field is set only if storeSettings exists: this command never creates a partial
// store object, which would fail the server's required-field checks.
function register(manifest, kind) {
    const changes = [];
    const images = manifest.images && typeof manifest.images === "object" ? manifest.images : { entry: [] };
    const entries = asArray(images.entry);
    let entry = entries.find(e => e && e.string === kind.file);
    if (!entry) {
        const first = entries.find(e => e && e.Image && e.Image.palType);
        entry = { string: kind.file, Image: { content: "", contentType: "image/png", filename: kind.file, palType: first ? first.Image.palType : "palTypeConsole" } };
        entries.push(entry);
        changes.push("images." + kind.file + " added");
    } else {
        entry.Image = entry.Image && typeof entry.Image === "object" ? entry.Image : {};
        if (entry.Image.contentType !== "image/png" || entry.Image.filename !== kind.file) {
            entry.Image.contentType = "image/png";
            entry.Image.filename = kind.file;
            changes.push("images." + kind.file + " fixed");
        }
    }
    if (changes.length || !Array.isArray(images.entry)) images.entry = entries;
    manifest.images = images;
    const ss = manifest.storeSettings;
    if (ss && typeof ss === "object") {
        if (ss[kind.field] !== kind.file) { ss[kind.field] = kind.file; changes.push("storeSettings." + kind.field); }
    }
    return changes;
}

async function run(_subcmd, args) {
    const o = parseArgs(args);
    const kind = KINDS[o.kind];
    for (const src of o.sources) if (!fs.existsSync(path.resolve(src))) throw new Error("Source not found: " + src);
    if (o.preview) {
        const out = path.resolve(o.dir, o.out || path.join("assets", "store-" + o.kind + "-preview.png"));
        await withBrowser(b => preview(b, o.sources.map(s => path.resolve(s)), kind, out));
        console.log("Preview of " + o.sources.length + " candidate(s): " + out + " (nothing registered)");
        return 0;
    }
    const manifestPath = path.join(o.dir, "pal.json");
    if (!fs.existsSync(manifestPath)) throw new Error("No pal.json in " + o.dir + " (use --dir <workspace>)");
    // Validate the manifest before touching images/ so a failed run never replaces a good image.
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const changes = register(manifest, kind);
    const target = path.join(o.dir, "images", kind.file);
    if (o.sources.length) {
        const src = path.resolve(o.sources[0]);
        const buf = fs.readFileSync(src);
        let exact = false;
        try { const d = pngSize(buf); exact = d.width === kind.width && d.height === kind.height; } catch (e) { /* not a PNG: render it */ }
        const png = exact ? buf : await withBrowser(b => render(b, src, kind));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        if (src !== target) fs.writeFileSync(target, png);
    } else if (!fs.existsSync(target)) {
        throw new Error("images/" + kind.file + " not found; pass an image source");
    }
    const { width, height } = pngSize(fs.readFileSync(target));
    if (width !== kind.width || height !== kind.height) {
        throw new Error("images/" + kind.file + " is " + width + "x" + height + "; pass it as a source to fit it to " + kind.width + "x" + kind.height);
    }
    if (changes.length) fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
    console.log("images/" + kind.file + " ok (" + kind.width + "x" + kind.height + " PNG)");
    console.log(changes.length ? "pal.json updated: " + changes.join(", ") : "pal.json unchanged (already registered)");
    if (!manifest.storeSettings) {
        console.log("Note: pal.json has no storeSettings yet. Add it, then set storeSettings." + kind.field + " to \"" + kind.file + "\".");
    }
    return 0;
}

module.exports = { run, register, KINDS };
