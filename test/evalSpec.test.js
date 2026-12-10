"use strict";
const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const { listSpecs, resolveSpec, injectSpec, SPECS_DIR } = require("../src/core/evalSpec");
const { lintSpec } = require("../src/core/spec");
const { tmpWorkspace } = require("./helpers");

test("listSpecs returns the 5 frozen benchmark specs in code-point order", () => {
    const originalReaddirSync = fs.readdirSync;
    let specs;
    try {
        fs.readdirSync = function(dir, options) {
            const entries = originalReaddirSync.call(fs, dir, options);
            return path.resolve(dir) === path.resolve(SPECS_DIR) ? entries.reverse() : entries;
        };
        specs = listSpecs();
    } finally { fs.readdirSync = originalReaddirSync; }
    assert.equal(specs.length, 5);
    assert.deepEqual(specs.map(s => s.key), [
        "01_crud_equipment_checkout",
        "02_data_structures_company_directory",
        "03_console_tx_service_requests",
        "04_interpal_tunnels_partner_bridge",
        "05_marketing_website"
    ]);
    const eq = specs.find(s => s.key === "01_crud_equipment_checkout");
    assert.equal(eq.suggestedName, "equipment_checkout");
});

test("listSpecs returns the scenario.json names and titles", () => {
    assert.deepEqual(listSpecs().map(s => [s.key, s.suggestedName]), [
        ["01_crud_equipment_checkout", "equipment_checkout"],
        ["02_data_structures_company_directory", "company_directory"],
        ["03_console_tx_service_requests", "service_requests"],
        ["04_interpal_tunnels_partner_bridge", "partner_bridge"],
        ["05_marketing_website", "signal_ridge"]
    ]);
});

test("every eval spec.json lints with 0 errors, is approved, and has 1-5 checks per chunk", () => {
    const specs = listSpecs();
    assert.equal(specs.length, 5);
    for (const spec of specs) {
        const text = fs.readFileSync(path.join(spec.dir, "spec.json"), "utf8");
        const findings = lintSpec(text);
        assert.deepEqual(findings.filter(f => f.severity === "error"), [], spec.key + " should lint with 0 errors");
        const parsed = JSON.parse(text);
        assert.equal(parsed.status, "approved", spec.key + " should be approved");
        assert.ok(Array.isArray(parsed.chunks) && parsed.chunks.length > 0, spec.key + " should have chunks");
        for (const chunk of parsed.chunks) {
            assert.ok(chunk.checks.length >= 1 && chunk.checks.length <= 5,
                spec.key + " chunk " + chunk.id + " should have 1-5 checks");
        }
    }
});

test("resolveSpec throws a helpful error on an unknown key", () => {
    assert.throws(() => resolveSpec("bogus"), /Unknown eval spec "bogus"\. Available: 01_/);
});

test("resolveSpec keeps exact, numeric, and suggested-name standard resolution", () => {
    for (const key of ["01_crud_equipment_checkout", "01", "1", "equipment_checkout"]) {
        assert.equal(resolveSpec(key).key, "01_crud_equipment_checkout");
    }
});

test("injectSpec writes spec.json verbatim and writes no SPEC.md or EXECUTION.md", () => {
    const ws = tmpWorkspace();
    const spec = resolveSpec("01_crud_equipment_checkout");
    const r = injectSpec(ws, spec);
    assert.deepEqual(r.written, ["spec.json"]);
    assert.ok(fs.existsSync(path.join(ws, "spec.json")), "spec.json should exist at workspace root");
    assert.ok(!fs.existsSync(path.join(ws, "SPEC.md")), "SPEC.md should not be written");
    assert.ok(!fs.existsSync(path.join(ws, "EXECUTION.md")), "EXECUTION.md should not be written");
    const written = fs.readFileSync(path.join(ws, "spec.json"), "utf8");
    const source = fs.readFileSync(path.join(spec.dir, "spec.json"), "utf8");
    assert.equal(written, source);
    fs.rmSync(ws, { recursive: true, force: true });
});

test("injectSpec never overwrites an existing spec.json", () => {
    const ws = tmpWorkspace();
    const spec = resolveSpec("01_crud_equipment_checkout");
    injectSpec(ws, spec);
    fs.writeFileSync(path.join(ws, "spec.json"), "MODIFIED BY AGENT");
    const r2 = injectSpec(ws, spec);
    assert.ok(r2.skipped.includes("spec.json"));
    assert.equal(fs.readFileSync(path.join(ws, "spec.json"), "utf8"), "MODIFIED BY AGENT");
    fs.rmSync(ws, { recursive: true, force: true });
});
