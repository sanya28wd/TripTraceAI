"use strict";

// Runs the real Node storage code against the real privacy gateway (FastAPI + redaction core) with
// fake detectors. Needs python3 with fastapi, uvicorn, pillow, opencv, numpy. Run: node --test test/redaction-flow.test.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");
const { createHash } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");

const { openDatabase } = require("../src/db");
const { createTrip } = require("../src/trips-repo");
const { redactImage } = require("../src/redaction-client");
const { createCase, getCase, listAuditEvents } = require("../src/cases-repo");
const { CaseNotFoundError, getServableImage, listCaseImages, PrivacyBlockedError, saveCaseImage, saveCaseImageTransaction } = require("../src/images-repo");

const python = process.env.PYTHON ?? "python3";
const serviceDir = path.join(__dirname, "..", "..", "privacy-service");
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "triptrace-redaction-"));

const run = (code, ...args) => {
  const result = spawnSync(python, ["-c", code, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};

// The central checkerboard represents fine detail inside the fake detector's face box.
const fixturePath = path.join(workDir, "cabin.png");
run(`
from PIL import Image
import sys

image = Image.new("RGB", (200, 100), (200, 120, 40))
for y in range(30, 70):
    for x in range(80, 120):
        level = 255 * ((x + y) % 2)
        image.putpixel((x, y), (level, level, level))
image.save(sys.argv[1])
`, fixturePath);
const originalBytes = fs.readFileSync(fixturePath);

/** @param {string} file @returns {{center: number[], corner: number[]}} */
const samplePixels = (file) => JSON.parse(run(`
from PIL import Image
import json
import sys

with Image.open(sys.argv[1]) as image:
    rgb = image.convert("RGB")
    print(json.dumps({
        "center": [rgb.getpixel((x, 50))[0] for x in range(98, 103)],
        "corner": rgb.getpixel((10, 10)),
    }))
`, file));

let nextPort = 18100 + Math.floor(Math.random() * 500);
/** Starts the gateway in a mode and points the Node client at it. Returns a stop function. */
const startGateway = async (mode) => {
  const port = nextPort++;
  const child = spawn(python, [path.join(serviceDir, "tests", "fake_server.py"), String(port), mode], { stdio: "inherit" });
  process.env.REDACTION_URL = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try { await fetch(`${process.env.REDACTION_URL}/health`); return () => child.kill(); } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  child.kill();
  throw new Error("gateway did not start");
};

const newHarness = (sourceType = "detection") => {
  const dataDir = fs.mkdtempSync(path.join(workDir, "data-"));
  const db = openDatabase(dataDir);
  const { tripId } = createTrip(db, new Date());
  const { caseId } = createCase(db, { tripId, sourceType }, new Date());
  const objectFiles = () => (fs.existsSync(path.join(dataDir, "objects")) ? fs.readdirSync(path.join(dataDir, "objects")) : []);
  const upload = { caseId, contentType: "image/png", bytes: originalBytes };
  return { db, dataDir, caseId, objectFiles, upload };
};
const eventTypes = (db, caseId) => listAuditEvents(db, caseId).map((event) => event.eventType);

test("passed: only the redacted image is stored, and it is served and audited", async () => {
  const stop = await startGateway("ok");
  try {
    const { db, dataDir, caseId, objectFiles, upload } = newHarness();
    const image = await saveCaseImage(db, dataDir, upload, new Date());

    const files = objectFiles();
    assert.equal(files.length, 1, "exactly one object, no temp or original copy");
    const storedPath = path.join(dataDir, "objects", files[0]);
    assert.notDeepEqual(fs.readFileSync(storedPath), originalBytes);
    const original = samplePixels(fixturePath);
    const redacted = samplePixels(storedPath);
    assert.deepEqual(original.center, [0, 255, 0, 255, 0]);
    const [cell] = redacted.center;
    assert.ok(cell > 0 && cell < 255, "the mosaic cell averages the original fine detail");
    assert.deepEqual(redacted.center, Array(5).fill(cell), "the detailed pixels are replaced by one mosaic cell");
    assert.deepEqual(redacted.corner, original.corner, "pixels outside the face region are preserved");
    assert.equal(image.sha256, createHash("sha256").update(fs.readFileSync(storedPath)).digest("hex"));

    assert.equal(getCase(db, caseId).privacy, "passed");
    assert.equal(listCaseImages(db, caseId).length, 1);
    assert.notEqual(getServableImage(db, image.imageId), null);
    assert.deepEqual(eventTypes(db, caseId), ["case_created", "redaction_passed", "image_uploaded"]);
    const audit = listAuditEvents(db, caseId).find((event) => event.eventType === "redaction_passed");
    assert.deepEqual(audit.details.regionCounts, { face: 1 });
    assert.equal(JSON.stringify(audit).includes("box"), false, "audit holds counts, not coordinates");
  } finally { stop(); }
});

test("detector crash: nothing stored, case goes to manual review, reason audited", async () => {
  const stop = await startGateway("crash");
  try {
    const { db, dataDir, caseId, objectFiles, upload } = newHarness();
    await assert.rejects(saveCaseImage(db, dataDir, upload, new Date()), (error) => {
      assert.ok(error instanceof PrivacyBlockedError);
      assert.equal(error.reason, "detector_error:fake-face");
      assert.equal(error.unavailable, false);
      return true;
    });
    assert.deepEqual(objectFiles(), [], "no file on disk, redacted or not");
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM images").get().n, 0);
    const stored = getCase(db, caseId);
    assert.equal(stored.privacy, "failed");
    assert.equal(stored.status, "manual_review");
    assert.deepEqual(eventTypes(db, caseId), ["case_created", "privacy_check_failed", "manual_review_requested"]);
  } finally { stop(); }
});

test("gateway down: blocked as retryable, nothing stored", async () => {
  process.env.REDACTION_URL = "http://127.0.0.1:1"; // nothing listens here
  const { db, dataDir, objectFiles, upload } = newHarness();
  await assert.rejects(saveCaseImage(db, dataDir, upload, new Date()), (error) => {
    assert.equal(error.reason, "redaction_unavailable");
    assert.equal(error.unavailable, true);
    return true;
  });
  assert.deepEqual(objectFiles(), []);
});

test("overlapping uploads preserve the audit order and the latest case timestamp", async () => {
  const stop = await startGateway("ok");
  const { db, dataDir, caseId, upload } = newHarness();
  try {
    const firstStarted = new Date(getCase(db, caseId).updatedAt);
    const secondStarted = new Date(firstStarted.getTime() + 1);
    const approved = await redactImage(upload);
    assert.equal(approved.status, "passed");
    const redaction = Promise.withResolvers();
    const first = saveCaseImageTransaction(
      db, dataDir, upload, firstStarted, () => redaction.promise, () => {}, () => false,
    );
    const rejectSecond = () => Promise.resolve({ status: "failed", reason: "redaction_unavailable" });
    await assert.rejects(
      saveCaseImageTransaction(db, dataDir, upload, secondStarted, rejectSecond, () => {}, () => false),
      PrivacyBlockedError,
    );
    redaction.resolve(approved);
    const stored = await first;
    assert.equal(stored.uploadedAt, secondStarted.toISOString());
    assert.equal(getCase(db, caseId).updatedAt, secondStarted.toISOString());
    assert.deepEqual(eventTypes(db, caseId), ["case_created", "privacy_check_failed", "redaction_passed", "image_uploaded"]);
  } finally {
    db.close();
    stop();
  }
});

test("gateway without detectors (503): blocked", async () => {
  const stop = await startGateway("notready");
  try {
    const { db, dataDir, objectFiles, upload } = newHarness();
    await assert.rejects(saveCaseImage(db, dataDir, upload, new Date()), (error) => error.reason === "detectors_not_ready" && error.unavailable);
    assert.deepEqual(objectFiles(), []);
  } finally { stop(); }
});

test("a 'passed' reply that is not a real image is refused", async () => {
  const { db, dataDir, caseId, objectFiles, upload } = newHarness();
  const lying = async () => ({ status: "passed", bytes: Buffer.from("definitely not a jpeg"), contentType: "image/jpeg", report: { policyVersion: "x", detectors: {}, regionCounts: {}, regions: [] } });
  await assert.rejects(saveCaseImage(db, dataDir, upload, new Date(), lying), (error) => error.reason === "redaction_bad_response");
  assert.deepEqual(objectFiles(), []);
  assert.equal(getCase(db, caseId).privacy, "failed");
});

test("blocking does not rewind a case that has already moved on", async () => {
  const { db, dataDir, caseId, upload } = newHarness("passenger_claim");
  const failing = async () => ({ status: "failed", reason: "decode_failed" });
  await assert.rejects(saveCaseImage(db, dataDir, upload, new Date(), failing), PrivacyBlockedError);
  assert.equal(getCase(db, caseId).status, "claim_submitted");
  assert.deepEqual(eventTypes(db, caseId), ["claim_submitted", "privacy_check_failed"]);
});

test("unknown case: no redaction call, no side effects", async () => {
  const { db, dataDir, objectFiles, upload } = newHarness();
  let called = false;
  const spy = async () => { called = true; return { status: "failed", reason: "x" }; };
  await assert.rejects(saveCaseImage(db, dataDir, { ...upload, caseId: "CASE-missing" }, new Date(), spy), CaseNotFoundError);
  assert.equal(called, false);
  assert.deepEqual(objectFiles(), []);
});

test("migration: a Phase 3 database gains the columns and its old images are never served", () => {
  const dataDir = fs.mkdtempSync(path.join(workDir, "legacy-"));
  const legacy = new DatabaseSync(path.join(dataDir, "triptrace.sqlite"));
  legacy.exec(`
    CREATE TABLE trips (trip_id TEXT PRIMARY KEY, created_at TEXT NOT NULL);
    CREATE TABLE cases (case_id TEXT PRIMARY KEY, trip_id TEXT NOT NULL, status TEXT NOT NULL, source_type TEXT NOT NULL, privacy TEXT NOT NULL DEFAULT 'not_started', created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE images (image_id TEXT PRIMARY KEY, case_id TEXT NOT NULL, content_type TEXT NOT NULL, size_bytes INTEGER NOT NULL, sha256 TEXT NOT NULL, storage_key TEXT NOT NULL UNIQUE, uploaded_at TEXT NOT NULL);
    INSERT INTO trips VALUES ('TRIP-20260101-AAAA', '2026-01-01T00:00:00Z');
    INSERT INTO cases VALUES ('CASE-old', 'TRIP-20260101-AAAA', 'detected', 'detection', 'not_started', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
    INSERT INTO images VALUES ('IMAGE-old', 'CASE-old', 'image/jpeg', 10, 'abc', '11111111-1111-1111-1111-111111111111', '2026-01-01T00:00:00Z');
  `);
  legacy.close();
  const db = openDatabase(dataDir);
  assert.equal(db.prepare("SELECT redaction_status AS s FROM images WHERE image_id = 'IMAGE-old'").get().s, "not_started");
  assert.equal(getServableImage(db, "IMAGE-old"), null);
  assert.deepEqual(listCaseImages(db, "CASE-old"), []);
  openDatabase(dataDir).close(); // a second start must not fail on the existing columns
});

test.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
