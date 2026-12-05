// Run from api/: node --test test/server-matching.test.js
// Goes through the real server.js: match -> driver alert -> secure -> matched.
"use strict";

process.env.TRIPTRACE_PERSISTENT_INBOX = "1";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");

const { openDatabase } = require("../src/db");
const { createTrip } = require("../src/trips-repo");
const { appendAuditEvent, createCase, getCase } = require("../src/cases-repo");
const { createRequestHandler } = require("../src/server");

test("server: a matched claim reaches the driver inbox and completes", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "server-match-"));
  const db = openDatabase(dataDir);
  const server = http.createServer(createRequestHandler({ db, dataDir }));
  await new Promise((resolve) => server.listen(0, resolve));
  t.after(() => { server.close(); db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

  const fields = { category: "bag", colour: "black", sizeHint: "medium", seatAreaHint: "left_seat", sensitive: false, confidenceBand: "high" };
  const { tripId } = createTrip(db, new Date());
  const item = createCase(db, { tripId, sourceType: "detection" }, new Date());
  const claim = createCase(db, { tripId, sourceType: "passenger_claim" }, new Date());
  const add = (caseId, eventType, details) => appendAuditEvent(db, { caseId, eventType, occurredAt: new Date().toISOString(), actorType: "model", details });
  add(item.caseId, "evidence_described", { input: { imageId: "IMAGE-test" }, output: { ...fields, noItem: false } });
  add(claim.caseId, "claim_parsed", { output: { ...fields, language: "en" } });

  const call = async (url, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(response.status, 200, url);
    return response.json();
  };

  assert.equal((await call("/v1/driver/demo-config")).inbox, "persistent");
  assert.equal((await call(`/v1/cases/${claim.caseId}/match`, {})).driverAlert, "created");
  const [alert] = (await call("/v1/driver/alerts")).alerts;
  assert.equal(alert.caseId, item.caseId);
  await call(`/v1/driver/alerts/${alert.alertId}/actions`, { action: "secure" });
  assert.equal(getCase(db, claim.caseId).status, "matched");
  assert.equal(getCase(db, item.caseId).status, "matched");
});
