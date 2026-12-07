"use strict";

// The ride demo end to end: real privacy gateway (fake detectors), real storage, a scripted
// item detector. Needs python3 with fastapi, uvicorn, pillow, opencv, numpy.
// Run: node --test test/ride-demo.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const { openDatabase } = require("../src/db");
const { getCase, listAuditEvents } = require("../src/cases-repo");
const { getServableCrop } = require("../src/images-repo");
const { readObject } = require("../src/object-store");
const { createDriverInbox } = require("../src/driver-alerts-repo");
const { getCaseEvidence } = require("../src/evidence-repo");
const { DetectorUnavailableError } = require("../src/detection-provider");
const { createRideDemo, isRideClaim, RideStepError, wasAlreadyThere } = require("../src/ride-demo");

const python = process.env.PYTHON ?? "python3";
const serviceDir = path.join(__dirname, "..", "..", "privacy-service");
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "triptrace-ride-"));

const photo = (name, rgb) => {
  const file = path.join(workDir, `${name}.png`);
  const made = spawnSync(python, ["-c", `from PIL import Image; import sys; Image.new('RGB',(200,100),(${rgb})).save(sys.argv[1])`, file], { encoding: "utf8" });
  assert.equal(made.status, 0, made.stderr);
  return { contentType: "image/png", bytes: fs.readFileSync(file) };
};
const beforePhoto = photo("before", "90,90,90");
const afterPhoto = photo("after", "120,100,80");
const jpeg = (marker) => Buffer.from([0xff, 0xd8, 0xff, 0xe0, marker, 0x01, 0x02, 0xff, 0xd9]);
const item = (category, x, overrides = {}) => ({
  category, detectorClass: category, score: 0.9, confidenceBand: "high", seatAreaHint: "left_seat",
  boundingBox: { x, y: 0.4, width: 0.2, height: 0.2 }, cropBytes: jpeg(0x40 + Math.round(x * 10)), ...overrides,
});
const sunglasses = item("clothing_accessory", 0.1);

let stopGateway = () => {};
test.before(async () => {
  const port = 19000 + Math.floor(Math.random() * 300);
  const child = spawn(python, [path.join(serviceDir, "tests", "fake_server.py"), String(port), "ok"], { stdio: "inherit" });
  process.env.REDACTION_URL = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try { await fetch(`${process.env.REDACTION_URL}/health`); stopGateway = () => child.kill(); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  child.kill();
  throw new Error("gateway did not start");
});
test.after(() => { stopGateway(); fs.rmSync(workDir, { recursive: true, force: true }); });

/** A ride whose detector answers from a script: one list of items per photo, in order. */
const ride = (...answers) => {
  const dataDir = fs.mkdtempSync(path.join(workDir, "data-"));
  const db = openDatabase(dataDir);
  const seen = [];
  const detect = async (input) => {
    seen.push(Buffer.from(input.bytes));
    const next = answers.shift();
    if (next === "fail") return { status: "failed", reason: "detector_unavailable" };
    return { status: next.length ? "item" : "no_item", modelVersion: "model@1", items: next };
  };
  const demo = createRideDemo({ db, dataDir, driverId: "DRIVER-T", vehicleId: "VEHICLE-T", detect });
  const { tripId } = demo.startRide(new Date());
  const objects = () => fs.readdirSync(path.join(dataDir, "objects")).filter((f) => !f.startsWith("."));
  return { db, dataDir, demo, tripId, seen, objects, inbox: createDriverInbox(db, "DRIVER-T") };
};
const events = (db, caseId) => listAuditEvents(db, caseId).map((event) => event.eventType);

test("large item: the driver's own sunglasses are ignored, the backpack alerts the driver only after the passenger reports", async () => {
  const r = ride([sunglasses], [sunglasses, item("bag", 0.6)]);
  const before = await r.demo.takePhoto(r.tripId, "before", beforePhoto, new Date());
  assert.equal(before.openedCaseId, null);
  assert.notDeepEqual(r.seen[0], beforePhoto.bytes, "the detector must only see the redacted photo");

  const after = await r.demo.takePhoto(r.tripId, "after", afterPhoto, new Date());
  assert.deepEqual(after.photos.after.detection.items.map((i) => [i.category, i.alreadyThere]), [["clothing_accessory", true], ["bag", false]]);
  assert.equal(getCase(r.db, after.openedCaseId).status, "detected");
  assert.deepEqual(r.inbox.list(), [], "nobody is alerted before the passenger reports");

  const claim = r.demo.submitClaim({ tripId: r.tripId, category: "bag", description: "A grey backpack" }, new Date());
  assert.equal(claim.outcome, "driver_alerted");
  assert.doesNotMatch(claim.passengerMessage, /backpack|bag|photo|camera/i, "the passenger is not told what the camera saw");
  const [alert] = r.inbox.list();
  assert.equal(alert.detectedItem.category, "bag");
  const cropId = alert.detectedItem.imageUrl.replace("/v1/images/", "");
  assert.deepEqual(await readObject(r.dataDir, getServableCrop(r.db, cropId).storageKey), jpeg(0x46));
  assert.deepEqual(events(r.db, after.openedCaseId), ["case_created", "redaction_passed", "claim_submitted", "driver_alerted"]);

  const secured = r.inbox.complete(alert.alertId, "secure", new Date().toISOString());
  assert.equal(secured.caseStatus, "secured");
  const view = r.demo.getRide(r.tripId);
  assert.equal(view.case.status, "secured");
  assert.equal(view.alert.outcome, "secure");
  assert.equal(getCaseEvidence(r.db, after.openedCaseId).detection.items[0].crop.url, alert.detectedItem.imageUrl);
  assert.ok(!JSON.stringify(view).includes("0.9"), "no raw scores in the ride view");
});

test("small item: keys alert the driver", async () => {
  const r = ride([], [item("keys", 0.3)]);
  await r.demo.takePhoto(r.tripId, "before", beforePhoto, new Date());
  await r.demo.takePhoto(r.tripId, "after", afterPhoto, new Date());
  assert.equal(r.demo.submitClaim({ tripId: r.tripId, category: "keys", description: "House keys" }, new Date()).outcome, "driver_alerted");
});

test("sensitive item: a wallet goes to operations, never to the driver, and keeps no crop", async () => {
  const r = ride([], [item("wallet", 0.3)]);
  await r.demo.takePhoto(r.tripId, "before", beforePhoto, new Date());
  const after = await r.demo.takePhoto(r.tripId, "after", afterPhoto, new Date());
  assert.equal(r.objects().length, 2, "two photos, no crop");
  const claim = r.demo.submitClaim({ tripId: r.tripId, category: "wallet", description: "Brown wallet" }, new Date());
  assert.equal(claim.outcome, "manual_review");
  assert.deepEqual(r.inbox.list(), []);
  assert.equal(listAuditEvents(r.db, after.openedCaseId).at(-1).details.reason, "sensitive_item_detected");
});

test("no item: nothing new after the ride opens no case; a report then goes to operations", async () => {
  const r = ride([sunglasses], [sunglasses]);
  await r.demo.takePhoto(r.tripId, "before", beforePhoto, new Date());
  const after = await r.demo.takePhoto(r.tripId, "after", afterPhoto, new Date());
  assert.equal(after.openedCaseId, null);
  assert.equal(after.case, null);
  const claim = r.demo.submitClaim({ tripId: r.tripId, category: "phone", description: "My phone" }, new Date());
  assert.equal(claim.outcome, "manual_review");
  const stored = getCase(r.db, claim.caseId);
  assert.deepEqual([stored.sourceType, stored.status], ["passenger_claim", "manual_review"]);
  assert.equal(listAuditEvents(r.db, claim.caseId).at(-1).details.reason, "claim_without_detection");
});

test("a report that does not match what the camera found goes to operations", async () => {
  const r = ride([], [item("keys", 0.3)]);
  await r.demo.takePhoto(r.tripId, "before", beforePhoto, new Date());
  const after = await r.demo.takePhoto(r.tripId, "after", afterPhoto, new Date());
  assert.equal(r.demo.submitClaim({ tripId: r.tripId, category: "bag", description: "A red bag" }, new Date()).outcome, "manual_review");
  assert.deepEqual(r.inbox.list(), []);
  assert.equal(listAuditEvents(r.db, after.openedCaseId).at(-1).details.reason, "claim_does_not_match_detection");
});

test("a medium-confidence item goes to operations", async () => {
  const r = ride([], [item("bag", 0.3, { confidenceBand: "medium" })]);
  await r.demo.takePhoto(r.tripId, "before", beforePhoto, new Date());
  const after = await r.demo.takePhoto(r.tripId, "after", afterPhoto, new Date());
  assert.equal(r.demo.submitClaim({ tripId: r.tripId, category: "bag", description: "Bag" }, new Date()).outcome, "manual_review");
  assert.equal(listAuditEvents(r.db, after.openedCaseId).at(-1).details.reason, "low_confidence_detection");
});

test("steps must happen in order, once each", async () => {
  const r = ride([], []);
  await assert.rejects(r.demo.takePhoto(r.tripId, "after", afterPhoto, new Date()), (e) => e instanceof RideStepError && e.code === "before_photo_missing");
  assert.throws(() => r.demo.submitClaim({ tripId: r.tripId, category: "bag", description: "x" }, new Date()), (e) => e.code === "ride_not_finished");
  await r.demo.takePhoto(r.tripId, "before", beforePhoto, new Date());
  await assert.rejects(r.demo.takePhoto(r.tripId, "before", beforePhoto, new Date()), (e) => e.code === "photo_already_taken");
  await r.demo.takePhoto(r.tripId, "after", afterPhoto, new Date());
  r.demo.submitClaim({ tripId: r.tripId, category: "bag", description: "x" }, new Date());
  assert.throws(() => r.demo.submitClaim({ tripId: r.tripId, category: "bag", description: "x" }, new Date()), (e) => e.code === "claim_already_submitted");
});

test("a detector outage stores nothing, and the same photo can be retaken", async () => {
  const r = ride([], "fail", [item("bag", 0.3)]);
  await r.demo.takePhoto(r.tripId, "before", beforePhoto, new Date());
  await assert.rejects(r.demo.takePhoto(r.tripId, "after", afterPhoto, new Date()), DetectorUnavailableError);
  assert.equal(r.objects().length, 1);
  assert.equal(r.demo.getRide(r.tripId).photos.after, null);
  const after = await r.demo.takePhoto(r.tripId, "after", afterPhoto, new Date());
  assert.ok(after.openedCaseId);
});

test("comparison and claim validation", () => {
  const box = (x, y) => ({ x, y, width: 0.2, height: 0.2 });
  assert.equal(wasAlreadyThere({ category: "bag", boundingBox: box(0.5, 0.5) }, [{ category: "bag", boundingBox: box(0.55, 0.5) }]), true);
  assert.equal(wasAlreadyThere({ category: "bag", boundingBox: box(0.5, 0.5) }, [{ category: "keys", boundingBox: box(0.55, 0.5) }]), false);
  assert.equal(wasAlreadyThere({ category: "bag", boundingBox: box(0.5, 0.5) }, [{ category: "bag", boundingBox: box(0.1, 0.1) }]), false);
  assert.equal(wasAlreadyThere({ category: "bag", boundingBox: box(0.5, 0.5) }, [{ category: "electronics_large", boundingBox: box(0.51, 0.5) }]), true);
  assert.equal(isRideClaim({ tripId: "TRIP-1", category: "bag", description: "black bag" }), true);
  assert.equal(isRideClaim({ tripId: "TRIP-1", category: "spaceship", description: "x" }), false);
  assert.equal(isRideClaim({ tripId: "TRIP-1", category: "bag", description: "   " }), false);
});
