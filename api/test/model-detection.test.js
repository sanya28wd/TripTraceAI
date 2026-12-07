"use strict";

// The trained-detector provider end to end: real privacy gateway (fake detectors), real storage,
// a fake item detector. Needs python3 with fastapi, uvicorn, pillow, opencv, numpy.
// Run: node --test test/model-detection.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const { openDatabase } = require("../src/db");
const { createTrip } = require("../src/trips-repo");
const { createCase, getCase, listAuditEvents } = require("../src/cases-repo");
const { getServableCrop } = require("../src/images-repo");
const { listEvidenceResults } = require("../src/evidence-results");
const { readObject } = require("../src/object-store");
const { saveDetectionUpload } = require("../src/detection-upload");
const { createModelDetection, DetectorUnavailableError } = require("../src/detection-provider");
const { detectItems } = require("../src/detector-client");
const { getCaseEvidence, listEvidence } = require("../src/evidence-repo");

const python = process.env.PYTHON ?? "python3";
const serviceDir = path.join(__dirname, "..", "..", "privacy-service");
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "triptrace-model-"));

const fixturePath = path.join(workDir, "cabin.png");
const made = spawnSync(python, ["-c", "from PIL import Image; import sys; Image.new('RGB',(200,100),(200,120,40)).save(sys.argv[1])", fixturePath], { encoding: "utf8" });
assert.equal(made.status, 0, made.stderr);
const originalBytes = fs.readFileSync(fixturePath);
const jpeg = (marker) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, marker, 0x01, 0x02, 0xff, 0xd9]);

let stopGateway = () => {};
test.before(async () => {
  const port = 18700 + Math.floor(Math.random() * 300);
  const child = spawn(python, [path.join(serviceDir, "tests", "fake_server.py"), String(port), "ok"], { stdio: "inherit" });
  process.env.REDACTION_URL = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try { await fetch(`${process.env.REDACTION_URL}/health`); stopGateway = () => child.kill(); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  child.kill();
  throw new Error("gateway did not start");
});
test.after(() => { stopGateway(); fs.rmSync(workDir, { recursive: true, force: true }); });

const harness = () => {
  const dataDir = fs.mkdtempSync(path.join(workDir, "data-"));
  const db = openDatabase(dataDir);
  const { tripId } = createTrip(db, new Date());
  const { caseId } = createCase(db, { tripId, sourceType: "detection" }, new Date());
  const objectFiles = () => (fs.existsSync(path.join(dataDir, "objects")) ? fs.readdirSync(path.join(dataDir, "objects")).filter((f) => !f.startsWith(".")) : []);
  const alerts = () => db.prepare("SELECT * FROM driver_alerts WHERE case_id = ?").all(caseId);
  const run = (detect) => saveDetectionUpload({
    db, dataDir, provider: createModelDetection(detect), driverId: "DRIVER-T", vehicleId: "VEHICLE-T",
    resolveApprovedCrop: () => { throw new Error("the model path must not use the fixture crop"); },
  }, { caseId, contentType: "image/png", bytes: originalBytes }, new Date());
  return { db, dataDir, caseId, objectFiles, alerts, run };
};
const eventTypes = (db, caseId) => listAuditEvents(db, caseId).map((event) => event.eventType);
const detected = (overrides) => async () => ({
  status: "item", modelVersion: "model@1",
  items: [{ category: "bag", detectorClass: "backpack", score: 0.93, confidenceBand: "high", seatAreaHint: "left_seat",
    boundingBox: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 }, cropBytes: jpeg(0x31), ...overrides }],
});

test("high-confidence bag: the detector sees only redacted bytes, the driver gets a served redacted crop", async () => {
  const h = harness();
  let seen = null;
  const image = await h.run(async (input) => { seen = Buffer.from(input.bytes); return detected({})(); });
  assert.notDeepEqual(seen, originalBytes, "the detector must never receive the original upload");
  assert.equal(getCase(h.db, h.caseId).status, "driver_alerted");
  const [alert] = h.alerts();
  const item = JSON.parse(alert.item_json);
  assert.deepEqual({ category: item.category, colour: item.colour, seatAreaHint: item.seatAreaHint }, { category: "bag", colour: "unknown", seatAreaHint: "left_seat" });
  const cropId = item.imageUrl.replace("/v1/images/", "");
  assert.match(cropId, /^CROP-/);
  assert.deepEqual(await readObject(h.dataDir, getServableCrop(h.db, cropId).storageKey), jpeg(0x31));
  const stored = JSON.parse(h.db.prepare("SELECT result_json FROM detection_results WHERE case_id = ?").get(h.caseId).result_json);
  assert.equal(stored.crop, undefined, "crop bytes must not be written into result_json");
  assert.equal(stored.confidenceBand, "high");
  assert.ok(eventTypes(h.db, h.caseId).includes("driver_alerted"));
  assert.equal(image.caseId, h.caseId);
  assert.equal(h.objectFiles().length, 2);
  const [result] = listEvidenceResults(h.db);
  assert.equal(result.detection.status, "item", "the Results screen shows a trained-detector item, not a simulation");
  assert.equal(result.detection.items[0].confidenceBand, "high");
  assert.equal(result.detection.items[0].crop.url, item.imageUrl);
});

test("a sensitive item goes to operations review, never to the driver", async () => {
  const h = harness();
  await h.run(detected({ category: "wallet", detectorClass: "wallet" }));
  assert.equal(getCase(h.db, h.caseId).status, "manual_review");
  assert.deepEqual(h.alerts(), []);
  const review = listAuditEvents(h.db, h.caseId).find((event) => event.eventType === "manual_review_requested");
  assert.equal(review.details.reason, "sensitive_item_detected");
  assert.equal(h.objectFiles().length, 1, "no crop is kept without an alert");
});

test("a medium-confidence item goes to operations review", async () => {
  const h = harness();
  await h.run(detected({ confidenceBand: "medium", score: 0.6 }));
  assert.equal(getCase(h.db, h.caseId).status, "manual_review");
  assert.deepEqual(h.alerts(), []);
  assert.equal(listAuditEvents(h.db, h.caseId).find((event) => event.eventType === "manual_review_requested").details.reason, "low_confidence_detection");
});

test("no item closes the case", async () => {
  const h = harness();
  await h.run(async () => ({ status: "no_item", modelVersion: "model@1", items: [] }));
  assert.equal(getCase(h.db, h.caseId).status, "closed");
  assert.ok(eventTypes(h.db, h.caseId).includes("detection_no_item"));
});

test("a detector outage publishes nothing, and the same upload can be retried", async () => {
  const h = harness();
  await assert.rejects(h.run(async () => ({ status: "failed", reason: "detector_unavailable" })), DetectorUnavailableError);
  assert.deepEqual(h.objectFiles(), []);
  assert.equal(getCase(h.db, h.caseId).status, "detected");
  assert.deepEqual(eventTypes(h.db, h.caseId), ["case_created"]);
  await h.run(detected({}));
  assert.equal(getCase(h.db, h.caseId).status, "driver_alerted");
});

test("a failed publish deletes the crop file", async () => {
  const h = harness();
  h.db.exec("CREATE TEMP TRIGGER fail_alert BEFORE INSERT ON driver_alerts BEGIN SELECT RAISE(ABORT, 'simulated alert failure'); END;");
  await assert.rejects(h.run(detected({})), /simulated alert failure/);
  assert.deepEqual(h.objectFiles(), []);
  assert.equal(h.db.prepare("SELECT COUNT(*) AS n FROM detection_crops").get().n, 0);
});

test("crops are not served once their source image is not servable", async () => {
  const h = harness();
  await h.run(detected({}));
  const cropId = JSON.parse(h.alerts()[0].item_json).imageUrl.replace("/v1/images/", "");
  h.db.prepare("UPDATE images SET redaction_status = 'not_started' WHERE case_id = ?").run(h.caseId);
  assert.equal(getServableCrop(h.db, cropId), null);
  assert.equal(getServableCrop(h.db, "CROP-unknown"), null);
});

test("evidence records follow the contract: crop only on an alert, no raw scores", async () => {
  const alerted = harness();
  await alerted.run(detected({}));
  const record = getCaseEvidence(alerted.db, alerted.caseId);
  assert.equal(record.redaction.status, "passed");
  assert.equal(record.detection.status, "item");
  assert.equal(record.detection.modelVersion, "model@1");
  const [item] = record.detection.items;
  assert.deepEqual({ ...item, crop: undefined }, { category: "bag", colour: "unknown", seatAreaHint: "left_seat", confidenceBand: "high", crop: undefined });
  assert.match(item.crop.url, /^\/v1\/images\/CROP-/);
  assert.ok(!JSON.stringify(record).includes("0.93"), "raw score must not reach evidence");

  const reviewed = harness();
  await reviewed.run(detected({ confidenceBand: "medium", score: 0.6 }));
  const review = getCaseEvidence(reviewed.db, reviewed.caseId).detection.items[0];
  assert.equal(review.confidenceBand, "medium");
  assert.equal(review.crop, null);

  const empty = harness();
  await empty.run(async () => ({ status: "no_item", modelVersion: "model@1", items: [] }));
  assert.deepEqual(getCaseEvidence(empty.db, empty.caseId).detection, { status: "no_item", modelVersion: "model@1", items: [] });
  assert.equal(listEvidence(empty.db, 10).length, 1);

  const untouched = harness();
  assert.equal(getCaseEvidence(untouched.db, untouched.caseId), null);
  assert.deepEqual(listEvidence(untouched.db, 10), []);
});

// ---- detector client against a fake HTTP detector ----

const goodItem = {
  category: "bag", detectorClass: "handbag", score: 0.7, confidenceBand: "high", seatAreaHint: "right_seat",
  boundingBox: { x: 0.5, y: 0.5, width: 0.2, height: 0.2 }, crop: { contentType: "image/jpeg", base64: jpeg(0x50).toString("base64") },
};
const withDetector = async (status, payload, work) => {
  const server = http.createServer((request, response) => {
    request.resume();
    request.on("end", () => { response.writeHead(status, { "Content-Type": "application/json" }); response.end(typeof payload === "string" ? payload : JSON.stringify(payload)); });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.DETECTOR_URL = `http://127.0.0.1:${server.address().port}`;
  try { return await work(); } finally { server.close(); }
};
const call = () => detectItems({ bytes: jpeg(0x10), contentType: "image/jpeg" });

test("client accepts a well-formed reply", async () => {
  const result = await withDetector(200, { status: "item", modelVersion: "m@1", items: [goodItem] }, call);
  assert.equal(result.status, "item");
  assert.deepEqual(result.items[0].cropBytes, jpeg(0x50));
});

test("client fails closed on anything malformed or unavailable", async () => {
  const bad = [
    [200, { status: "item", modelVersion: "m@1", items: [] }],
    [200, { status: "no_item", modelVersion: "m@1", items: [goodItem] }],
    [200, { status: "item", modelVersion: "m@1", items: [{ ...goodItem, category: "passport_or_id" }] }],
    [200, { status: "item", modelVersion: "m@1", items: [{ ...goodItem, confidenceBand: "certain" }] }],
    [200, { status: "item", modelVersion: "m@1", items: [{ ...goodItem, boundingBox: { x: 2, y: 0, width: 0.1, height: 0.1 } }] }],
    [200, { status: "item", modelVersion: "m@1", items: [{ ...goodItem, crop: { contentType: "image/jpeg", base64: "aGVsbG8=" } }] }],
    [200, "not json"],
  ];
  for (const [status, payload] of bad) assert.equal((await withDetector(status, payload, call)).status, "failed", JSON.stringify(payload));
  assert.deepEqual(await withDetector(503, { status: "failed", reason: "detector_not_ready" }, call), { status: "failed", reason: "detector_not_ready" });
  process.env.DETECTOR_URL = "http://127.0.0.1:9";
  assert.deepEqual(await call(), { status: "failed", reason: "detector_unavailable" });
});
