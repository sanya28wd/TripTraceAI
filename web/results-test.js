"use strict";

/*
 * Phase 4 Results screen: checks the safety rules in js/evidence-view.js.
 * Run with: node web/results-test.js
 */

const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const { buildResultView } = require("./js/evidence-view.js");

// Load the browser fixtures without a DOM.
const sandbox = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, "js", "evidence-fixtures.js"), "utf8"), sandbox);
const fixtures = sandbox.window.TT_EVIDENCE_FIXTURES;
const byCase = (id) => structuredClone(fixtures.find((record) => record.caseId === id));

// Friday checkpoint: visible item.
const item = buildResultView(byCase("CASE-4001"));
assert.equal(item.outcome, "item");
assert.equal(item.items[0].categoryLabel, "Bag");
assert.equal(item.items[0].bandLabel, "High");
assert.equal(item.items[0].seatLabel, "rear right seat");
assert.equal(item.items[0].crop.url, "/assets/mock/black-bag-safe-crop.png");

// Friday checkpoint: no item is explicit, with no item fields and no crop.
const none = buildResultView(byCase("CASE-4003"));
assert.equal(none.outcome, "no_item");
assert.deepEqual(none.items, []);
assert.match(none.explanation, /don’t guess/);

// Friday checkpoint: privacy failure blocks the case and shows nothing from the image,
// even if a crop URL or item somehow arrives with it.
const leaky = byCase("CASE-4004");
leaky.detection = { status: "item", items: [{ category: "bag", colour: "black", seatAreaHint: "floor", confidenceBand: "high", crop: { url: "/raw.jpg" } }] };
const blocked = buildResultView(leaky);
assert.equal(blocked.outcome, "blocked");
assert.deepEqual(blocked.items, []);
assert.equal(JSON.stringify(blocked).includes("/raw.jpg"), false);
assert.equal(blocked.pipeline.find((step) => step.step === "detect").state, "skipped");

// Low confidence never reads as a finding.
const low = buildResultView(byCase("CASE-4002"));
assert.equal(low.outcome, "low_confidence");
assert.match(low.explanation, /never alert a driver/);

// Medium confidence is not enough to alert a driver either (bag is not sensitive).
const mediumRecord = structuredClone(byCase("CASE-4001"));
mediumRecord.detection.items = mediumRecord.detection.items.map((item) => ({ ...item, category: "bag", confidenceBand: "medium" }));
assert.equal(buildResultView(mediumRecord).outcome, "low_confidence");

// Sensitive categories always go to a person.
const sensitive = buildResultView(byCase("CASE-4005"));
assert.equal(sensitive.outcome, "item");
assert.equal(sensitive.items[0].sensitive, true);
assert.equal(sensitive.chip, "Needs review");

const mixed = byCase("CASE-4001");
mixed.detection.items[0].confidenceBand = "low";
for (const category of ["phone", "card"]) {
  mixed.detection.items[1] = { ...mixed.detection.items[0], category };
  const review = buildResultView(mixed);
  assert.equal(review.chip, "Needs review");
  assert.match(review.title, new RegExp(category));
  assert.equal(review.items[1].sensitive, true);
}

// Pending redaction shows nothing yet.
const pending = byCase("CASE-4001");
pending.redaction = { status: "pending" };
assert.equal(buildResultView(pending).outcome, "pending");
assert.deepEqual(buildResultView(pending).items, []);

// Invented categories, missing bands and unknown statuses fail visibly instead of being shown.
const invented = byCase("CASE-4001");
invented.detection.items[0].category = "unicorn";
assert.equal(buildResultView(invented).outcome, "invalid");
invented.detection.items[0].category = "constructor";
assert.equal(buildResultView(invented).outcome, "invalid");
const noBand = byCase("CASE-4001");
delete noBand.detection.items[0].confidenceBand;
assert.equal(buildResultView(noBand).outcome, "invalid");
const rawScoreOnly = byCase("CASE-4001");
rawScoreOnly.detection.items[0].confidenceBand = undefined;
rawScoreOnly.detection.items[0].confidence = 0.97;
assert.equal(buildResultView(rawScoreOnly).outcome, "invalid");
const oddStatus = byCase("CASE-4001");
oddStatus.detection.status = "maybe";
assert.equal(buildResultView(oddStatus).outcome, "invalid");
assert.equal(buildResultView(null).outcome, "invalid");

// Every fixture produces a renderable view.
fixtures.forEach((record) => assert.ok(buildResultView(record).title));

console.log("TripTrace results test passed.");

// The static demo copy of the mock data must match the API's fixtures.
assert.deepEqual(
  JSON.parse(fs.readFileSync(path.join(__dirname, "demo", "mock-cases.json"), "utf8")),
  JSON.parse(fs.readFileSync(path.join(__dirname, "..", "api", "mock-data", "cases.json"), "utf8")),
  "web/demo/mock-cases.json is out of date: copy api/mock-data/cases.json over it.",
);
console.log("Demo data matches the API fixtures.");
