"use strict";

// A detected item gets its description automatically after upload, so a claim can match it.
// Real privacy gateway (fake detectors), a fake item detector, a fake describer.
// Needs python3 with fastapi, uvicorn, pillow, opencv, numpy.
// Run: node --test test/detection-describe.test.js
process.env.TRIPTRACE_MODEL_DETECTION = "1";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { spawn, spawnSync } = require("node:child_process");

const { openDatabase } = require("../src/db");
const { createTrip } = require("../src/trips-repo");
const { appendAuditEvent, createCase, getCase, listAuditEvents } = require("../src/cases-repo");
const { createRequestHandler } = require("../src/server");

const python = process.env.PYTHON ?? "python3";
const serviceDir = path.join(__dirname, "..", "..", "privacy-service");
const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "triptrace-describe-"));
const fixturePath = path.join(workDir, "cabin.png");
const made = spawnSync(python, ["-c", "from PIL import Image; import sys; Image.new('RGB',(200,100),(30,30,30)).save(sys.argv[1])", fixturePath], { encoding: "utf8" });
assert.equal(made.status, 0, made.stderr);
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x31, 0x01, 0x02, 0xff, 0xd9]);

const listen = async (server) => { await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve)); return `http://127.0.0.1:${server.address().port}`; };
const stops = [];
test.before(async () => {
  const port = 19000 + Math.floor(Math.random() * 300);
  const gateway = spawn(python, [path.join(serviceDir, "tests", "fake_server.py"), String(port), "ok"], { stdio: "inherit" });
  stops.push(() => gateway.kill());
  process.env.REDACTION_URL = `http://127.0.0.1:${port}`;
  const detector = http.createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ status: "item", modelVersion: "m@1", items: [{
        category: "bag", detectorClass: "backpack", score: 0.93, confidenceBand: "high", seatAreaHint: "right_seat",
        boundingBox: { x: 0.1, y: 0.2, width: 0.3, height: 0.4 }, crop: { contentType: "image/jpeg", base64: jpeg.toString("base64") },
      }] }));
    });
  });
  process.env.DETECTOR_URL = await listen(detector);
  stops.push(() => { detector.closeAllConnections(); detector.close(); });
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try { await fetch(`${process.env.REDACTION_URL}/health`); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error("gateway did not start");
});
test.after(() => { stops.forEach((stop) => stop()); fs.rmSync(workDir, { recursive: true, force: true }); });

const fields = { category: "bag", colour: "black", sizeHint: "medium", seatAreaHint: "right_seat", sensitive: false, confidenceBand: "high" };

test("a detected item is described after upload and a matching claim finds it", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(workDir, "data-"));
  const db = openDatabase(dataDir);
  let described = 0;
  const describeEvidenceService = async () => {
    described += 1;
    return { status: "ok", evidence: { ...fields, noItem: false }, routingHint: "match", promptVersion: "test", model: "fake" };
  };
  const server = http.createServer(createRequestHandler({ db, dataDir, describeEvidenceService }));
  const base = await listen(server);
  t.after(() => { server.closeAllConnections(); server.close(); db.close(); });

  const { tripId } = createTrip(db, new Date());
  const item = createCase(db, { tripId, sourceType: "detection" }, new Date());
  const upload = () => fetch(`${base}/v1/cases/${item.caseId}/images`, { method: "POST", headers: { "Content-Type": "image/png" }, body: fs.readFileSync(fixturePath) });
  const first = await upload();
  assert.equal(first.status, 201);
  const { imageId } = await first.json();
  assert.equal(getCase(db, item.caseId).status, "driver_alerted");

  const describedEvent = async () => {
    for (let attempt = 0; attempt < 50; attempt += 1) {
      const event = listAuditEvents(db, item.caseId).find((e) => e.eventType === "evidence_described");
      if (event) return event;
      await new Promise((r) => setTimeout(r, 20));
    }
    return null;
  };
  const event = await describedEvent();
  assert.ok(event, "the upload must trigger a description");
  assert.equal(event.details.input.imageId, imageId);

  assert.equal((await upload()).status, 201, "a replayed upload still succeeds");
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(described, 1, "a replayed upload is not described twice");

  const claim = createCase(db, { tripId, sourceType: "passenger_claim" }, new Date());
  appendAuditEvent(db, { caseId: claim.caseId, eventType: "claim_parsed", occurredAt: new Date().toISOString(), actorType: "model", details: { output: { ...fields, language: "en" } } });
  const match = await fetch(`${base}/v1/cases/${claim.caseId}/match`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  assert.equal(match.status, 200);
  const body = await match.json();
  assert.equal(body.evidenceCaseId ?? body.candidates?.[0]?.evidenceCaseId, item.caseId, JSON.stringify(body));
});
