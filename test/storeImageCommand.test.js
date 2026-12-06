"use strict";
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const { tmpWorkspace } = require("./helpers");
const { run } = require("../src/cli/storeImageCommand");
const { pngSize } = require("../src/cli/iconCommand");
const { loadChromium } = require("../src/core/browser");

function crc32(buf) {
    let c, crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        c = (crc ^ buf[i]) & 0xff;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        crc = (crc >>> 8) ^ c;
    }
    return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
    return Buffer.concat([len, body, crc]);
}
function makePng(w, h) {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
    const raw = Buffer.alloc((w * 4 + 1) * h);
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
function ws(manifest) { return tmpWorkspace({ "pal.json": JSON.stringify(manifest) }); }
function readManifest(dir) { return JSON.parse(fs.readFileSync(path.join(dir, "pal.json"), "utf8")); }
function quiet(fn) {
    const orig = console.log; console.log = () => {};
    return fn().finally(() => { console.log = orig; });
}

test("store-image — registers each kind at its exact size and sets storeSettings, idempotent", async () => {
    const dir = ws({ storeSettings: { name: "X", templateLogo: "" } });
    const sizes = { icon: [56, 56, "store-icon.png", "icon"], logo: [275, 80, "store-logo.png", "logo"], template: [180, 125, "store-template-logo.png", "templateLogo"] };
    for (const kind of Object.keys(sizes)) {
        const [w, h] = sizes[kind];
        const src = path.join(dir, kind + "-src.png");
        fs.writeFileSync(src, makePng(w, h));
        await quiet(() => run("store-image", [kind, src, "--dir", dir]));
        assert.deepStrictEqual(pngSize(fs.readFileSync(path.join(dir, "images", sizes[kind][2]))), { width: w, height: h });
    }
    const m = readManifest(dir);
    assert.strictEqual(m.images.entry.length, 3);
    assert.deepStrictEqual(m.images.entry[0].Image, { content: "", contentType: "image/png", filename: "store-icon.png", palType: "palTypeConsole" });
    assert.deepStrictEqual(m.storeSettings, { name: "X", icon: "store-icon.png", logo: "store-logo.png", templateLogo: "store-template-logo.png" });
    const before = fs.readFileSync(path.join(dir, "pal.json"), "utf8");
    await quiet(() => run("store-image", ["icon", "--dir", dir]));
    assert.strictEqual(fs.readFileSync(path.join(dir, "pal.json"), "utf8"), before);
    fs.rmSync(dir, { recursive: true, force: true });
});

test("store-image — never creates a partial storeSettings object", async () => {
    const dir = ws({});
    const src = path.join(dir, "s.png");
    fs.writeFileSync(src, makePng(56, 56));
    await quiet(() => run("store-image", ["icon", src, "--dir", dir]));
    const m = readManifest(dir);
    assert.strictEqual(m.storeSettings, undefined);
    assert.strictEqual(m.images.entry.length, 1);
    fs.rmSync(dir, { recursive: true, force: true });
});

test("store-image — preserves other storeSettings keys and inherits palType", async () => {
    const dir = ws({
        images: { entry: { string: "a.png", Image: { content: "", contentType: "image/png", filename: "a.png", palType: "palTypeWeb" } } },
        storeSettings: { audience: "Enterprise", logo: "old.png" }
    });
    fs.mkdirSync(path.join(dir, "images"));
    fs.writeFileSync(path.join(dir, "images", "store-logo.png"), makePng(275, 80));
    await quiet(() => run("store-image", ["logo", "--dir", dir]));
    const m = readManifest(dir);
    assert.deepStrictEqual(m.storeSettings, { audience: "Enterprise", logo: "store-logo.png" });
    assert.strictEqual(m.images.entry.length, 2);
    assert.strictEqual(m.images.entry[1].Image.palType, "palTypeWeb");
    fs.rmSync(dir, { recursive: true, force: true });
});

test("store-image — rejects bad kind/flags/sources; wrong-size existing image fails without touching pal.json", async () => {
    const dir = ws({ storeSettings: {} });
    await assert.rejects(() => run("store-image", ["banner", "--dir", dir]), /needs a kind/);
    await assert.rejects(() => run("store-image", []), /needs a kind/);
    await assert.rejects(() => run("store-image", ["icon", "x.bmp", "--dir", dir]), /Unsupported image/);
    await assert.rejects(() => run("store-image", ["icon", "--nope"]), /Unknown flag/);
    await assert.rejects(() => run("store-image", ["icon", "--dir", dir]), /not found/);
    fs.mkdirSync(path.join(dir, "images"));
    fs.writeFileSync(path.join(dir, "images", "store-icon.png"), makePng(48, 48));
    const before = fs.readFileSync(path.join(dir, "pal.json"), "utf8");
    await assert.rejects(() => run("store-image", ["icon", "--dir", dir]), /48x48/);
    assert.strictEqual(fs.readFileSync(path.join(dir, "pal.json"), "utf8"), before);
    fs.rmSync(dir, { recursive: true, force: true });
});

async function chromiumOk() {
    const chromium = loadChromium();
    if (!chromium) return false;
    try { const b = await chromium.launch(); await b.close(); return true; } catch (e) { return false; }
}

test("store-image — fits SVG and oversized PNG; --preview registers nothing (skipped without Chromium)", async (t) => {
    if (!await chromiumOk()) return t.skip("Chromium unavailable");
    const dir = ws({ storeSettings: {} });
    const svg = path.join(dir, "l.svg");
    fs.writeFileSync(svg, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 30"><rect width="100" height="30" fill="navy"/></svg>');
    const big = path.join(dir, "big.png");
    fs.writeFileSync(big, makePng(600, 200));
    const before = fs.readFileSync(path.join(dir, "pal.json"), "utf8");
    await quiet(() => run("store-image", ["logo", "--preview", svg, big, "--dir", dir]));
    assert.ok(fs.existsSync(path.join(dir, "assets", "store-logo-preview.png")));
    assert.strictEqual(fs.readFileSync(path.join(dir, "pal.json"), "utf8"), before);
    assert.ok(!fs.existsSync(path.join(dir, "images", "store-logo.png")));
    for (const src of [svg, big]) {
        await quiet(() => run("store-image", ["logo", src, "--dir", dir]));
        assert.deepStrictEqual(pngSize(fs.readFileSync(path.join(dir, "images", "store-logo.png"))), { width: 275, height: 80 });
    }
    assert.strictEqual(readManifest(dir).storeSettings.logo, "store-logo.png");
    fs.rmSync(dir, { recursive: true, force: true });
});
