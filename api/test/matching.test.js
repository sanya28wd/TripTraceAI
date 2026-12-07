// Run from api/: node --test test/matching.test.js
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");

const { openDatabase } = require("../src/db");
const { createTrip } = require("../src/trips-repo");
const { appendAuditEvent, createCase, getCase, listAuditEvents } = require("../src/cases-repo");
const service = require("../src/matching-service");
const { createDriverInbox } = require("../src/driver-alerts-repo");
const { createMatchingRoutes } = require("../src/matching-routes");

const item = (overrides = {}) => ({ category: "bag", colour: "black", sizeHint: "medium", seatAreaHint: "left_seat", sensitive: false, noItem: false, confidenceBand: "high", ...overrides });
const claimOf = (overrides = {}) => ({ category: "bag", colour: "black", sizeHint: "medium", seatAreaHint: "left_seat", language: "en", sensitive: false, confidenceBand: "high", ...overrides });

const setup = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "match-"));
  const db = openDatabase(dir);
  t.after(() => { db.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { tripId } = createTrip(db, new Date());
  const event = (caseId, eventType, details) => appendAuditEvent(db, { caseId, eventType, occurredAt: new Date().toISOString(), actorType: "model", details });
  const addItem = (overrides) => {
    const { caseId } = createCase(db, { tripId, sourceType: "detection" }, new Date());
    event(caseId, "evidence_described", { input: { imageId: `IMAGE-${caseId}` }, output: item(overrides) });
    return caseId;
  };
  const parse = (caseId, overrides) => event(caseId, "claim_parsed", { output: claimOf(overrides) });
  const addClaim = (overrides) => {
    const { caseId } = createCase(db, { tripId, sourceType: "passenger_claim" }, new Date());
    parse(caseId, overrides);
    return caseId;
  };
  const status = (caseId) => getCase(db, caseId).status;
  const inbox = createDriverInbox(db, "DRIVER-MOCK-001");
  // Same two steps server.js performs for a driver action.
  const act = (action) => {
    const open = inbox.list().find((alert) => alert.allowedActions.length > 0);
    const done = inbox.complete(open.alertId, action, new Date().toISOString());
    service.recheckClaims(db, done.caseId);
    return done;
  };
  return { db, addItem, addClaim, parse, status, act, inbox };
};

const override = (db, caseId, decision, extra = {}) => service.applyOverride(db, caseId, { decision, reason: "Checked by operations reviewer.", actorId: "OPS-1", ...extra });

test("strong match alerts the driver, then matches once secured; ownership is never closed automatically", (t) => {
  const { db, addItem, addClaim, status, act } = setup(t);
  const itemId = addItem();
  const claimId = addClaim();
  const result = service.runMatch(db, claimId);
  assert.equal(result.action, "alert_driver");
  assert.equal(result.score, 1);
  assert.equal(result.driverAlert, "created");
  assert.equal(service.passengerResult(result).driverCheckPending, true);
  assert.equal(service.passengerResult(service.runMatch(db, claimId)).driverCheckPending, true);
  assert.equal(status(itemId), "driver_alerted");
  assert.equal(status(claimId), "claim_submitted");
  act("secure");
  assert.equal(status(itemId), "matched");
  assert.equal(status(claimId), "matched");
});

test("retrying a match writes nothing and creates no second alert", (t) => {
  const { db, addItem, addClaim, inbox } = setup(t);
  addItem();
  const claimId = addClaim();
  service.runMatch(db, claimId);
  const count = listAuditEvents(db, claimId).length;
  assert.equal(service.runMatch(db, claimId).duplicate, true);
  assert.equal(listAuditEvents(db, claimId).length, count);
  assert.equal(inbox.list().length, 1);
});

test("uncertain claim asks a question, accepts an answer, and stops after two questions", (t) => {
  const { db, addItem, addClaim, parse, status } = setup(t);
  addItem();
  const vague = { colour: "unknown", seatAreaHint: "unknown", sizeHint: null, confidenceBand: "medium" };
  const claimId = addClaim(vague);
  const first = service.runMatch(db, claimId);
  assert.equal(first.action, "ask_clarification");
  assert.match(first.clarificationQuestion, /colour/);
  assert.equal(status(claimId), "clarification_needed");
  assert.equal(service.runMatch(db, claimId).duplicate, true);
  parse(claimId, vague);
  assert.equal(service.runMatch(db, claimId).action, "ask_clarification");
  parse(claimId, vague);
  const escalated = service.runMatch(db, claimId);
  assert.equal(escalated.reason, "clarification_limit");
  assert.match(service.passengerResult(escalated).safePassengerMessage, /operations specialist.*don’t need to send anything else/);
  assert.equal(status(claimId), "manual_review");
});

test("a vague report on an empty trip asks what was lost before routing to review", (t) => {
  const { db, addClaim, parse, status } = setup(t);
  const claimId = addClaim({ category: "other_unclassified", colour: "unknown", confidenceBand: "low" });
  const first = service.passengerResult(service.runMatch(db, claimId));
  assert.equal(first.status, "clarification_needed");
  assert.equal(first.clarificationQuestion, "What kind of item did you lose?");
  assert.equal(first.driverCheckPending, false);
  parse(claimId, { category: "bag", colour: "black" });
  assert.equal(service.runMatch(db, claimId).reason, "claim_without_detection");
  assert.equal(status(claimId), "manual_review");
});

test("sensitive items escalate, even with a perfect score", (t) => {
  for (const category of ["passport_or_id", "medication", "phone"]) {
    const { db, addItem, addClaim, status, inbox } = setup(t);
    const itemId = addItem({ category });
    const claimId = addClaim({ category });
    const result = service.runMatch(db, claimId);
    assert.equal(result.reason, "sensitive_item");
    assert.equal(status(claimId), "manual_review");
    assert.equal(status(itemId), "detected");
    assert.equal(inbox.list().length, 0);
  }
});

test("conflicting colour, no detection and competing claims go to manual review", (t) => {
  const conflict = setup(t);
  conflict.addItem();
  assert.equal(service.runMatch(conflict.db, conflict.addClaim({ colour: "red" })).reason, "conflicting_details");

  const empty = setup(t);
  assert.equal(service.runMatch(empty.db, empty.addClaim()).reason, "claim_without_detection");

  const rival = setup(t);
  rival.addItem();
  const firstClaim = rival.addClaim();
  service.runMatch(rival.db, firstClaim);
  assert.equal(service.runMatch(rival.db, rival.addClaim()).reason, "competing_claims");
  rival.act("secure");
  assert.equal(rival.status(firstClaim), "manual_review");
});

test("two similar items ask for clarification", (t) => {
  const { db, addItem, addClaim } = setup(t);
  addItem();
  addItem();
  const result = service.runMatch(db, addClaim({ language: "ar" }));
  assert.equal(result.reason, "ambiguous_candidates");
  assert.deepEqual(result.followUp, { kind: "ambiguous_candidates", field: "sizeHint" });
  assert.equal(service.passengerResult(result).clarificationQuestion, "ما الحجم التقريبي للغرض؟");
});

test("each missing slot requires a targeted question, even when other details score highly", (t) => {
  const { db, addItem, addClaim } = setup(t);
  addItem();
  const variants = [
    [{ category: "other_unclassified", colour: "unknown", seatAreaHint: "unknown", sizeHint: null }, "category"],
    [{ colour: "unknown", seatAreaHint: "unknown", sizeHint: null }, "colour"],
    [{ seatAreaHint: "unknown", sizeHint: null }, "seatAreaHint"],
    [{ sizeHint: null }, "sizeHint"],
  ];
  for (const [claim, field] of variants) {
    const result = service.runMatch(db, addClaim(claim));
    assert.equal(result.status, "clarification_needed");
    assert.deepEqual(result.followUp, { kind: "missing_detail", field });
    assert.equal(service.passengerResult(result).clarificationQuestion.match(/\?/g).length, 1);
  }
});

test("conflict, low confidence and missing detail select a single follow-up", (t) => {
  const { db, addItem, addClaim } = setup(t);
  addItem();
  const variants = [
    [{ conflictField: "colour", colour: "unknown", seatAreaHint: "unknown", language: "ar" }, "passenger_conflict", "colour", /ألوانًا مختلفة.*؟$/],
    [{ confidenceBand: "low" }, "unclear_claim", "category", /What kind of item/],
    [{ seatAreaHint: "right_seat" }, "minor_conflict", "seatAreaHint", /Where in the vehicle/],
  ];
  for (const [claim, kind, field, question] of variants) {
    const result = service.runMatch(db, addClaim(claim));
    assert.deepEqual(result.followUp, { kind, field });
    assert.match(service.passengerResult(result).clarificationQuestion, question);
  }
});

test("driver finding nothing sends the waiting claim to review", (t) => {
  const { db, addItem, addClaim, status, act, inbox } = setup(t);
  const itemId = addItem();
  const claimId = addClaim();
  service.runMatch(db, claimId);
  const first = act("no_item");
  assert.equal(status(claimId), "manual_review");
  assert.equal(inbox.complete(first.alertId, "secure", new Date().toISOString()), null);
  assert.equal(service.listReviews(db).find((review) => review.caseId === itemId).manualReviewReason, "driver_reported_no_item");
  assert.throws(() => override(db, claimId, "accept_match"), { code: "item_not_secured" });
  // A second vehicle check on the same case must work despite one alert row per case.
  assert.equal(override(db, claimId, "alert_driver").driverAlert, "created");
  assert.notEqual(inbox.list()[0].alertId, first.alertId);
  act("secure");
  assert.equal(override(db, claimId, "accept_match").status, "matched");
});

test("override: sensitive item needs a secured item before a person can accept it", (t) => {
  const { db, addItem, addClaim, status, act } = setup(t);
  const itemId = addItem({ category: "wallet" });
  const claimId = addClaim({ category: "wallet" });
  service.runMatch(db, claimId);
  assert.throws(() => override(db, claimId, "accept_match"), { code: "item_not_secured" });
  assert.equal(listAuditEvents(db, claimId).some((event) => event.eventType === "manual_override"), false);
  assert.equal(override(db, claimId, "alert_driver").driverAlert, "created");
  act("secure");
  assert.equal(status(claimId), "manual_review");
  assert.equal(override(db, claimId, "accept_match").status, "matched");
  assert.equal(status(itemId), "matched");
  assert.equal(override(db, claimId, "close_resolved").status, "closed");
  const audit = listAuditEvents(db, claimId).find((event) => event.eventType === "manual_override").details;
  assert.equal(audit.actorId, "OPS-1");
  assert.equal(audit.automatedReason, "sensitive_item");
  assert.throws(() => override(db, claimId, "close_no_match"), { code: "override_not_available" });
});

test("HTTP: routes, validation and the passenger-safe block", async (t) => {
  const { db, addItem, addClaim } = setup(t);
  addItem();
  const claimId = addClaim({ colour: "red" });
  const handle = createMatchingRoutes({ db });
  const server = http.createServer(async (request, response) => {
    if (!(await handle(request, response, new URL(request.url, "http://x")))) { response.writeHead(404); response.end(); }
  });
  await new Promise((resolve) => server.listen(0, resolve));
  t.after(() => server.close());
  const call = async (url, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${url}`, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { code: response.status, body: await response.json() };
  };
  const matched = await call(`/v1/cases/${claimId}/match`, {});
  assert.equal(matched.code, 200);
  const safe = await call(`/v1/cases/${claimId}/passenger-match`, {});
  assert.deepEqual(safe.body, matched.body.passenger);
  assert.deepEqual(Object.keys(safe.body), ["caseId", "status", "language", "driverCheckPending", "clarificationQuestion", "safePassengerMessage"]);
  assert.equal(safe.body.status, "manual_review");
  assert.equal(safe.body.clarificationQuestion, null);
  assert.equal((await call("/v1/reviews")).body.reviews[0].manualReviewReason, "conflicting_details");
  assert.equal((await call(`/v1/cases/${claimId}/override`, { decision: "close_no_match" })).code, 400);
  assert.equal((await call(`/v1/cases/${claimId}/override`, { decision: "close_no_match", reason: "Not the same item at all.", actorId: "OPS-1" })).body.status, "closed");
  assert.equal((await call("/v1/cases/CASE-none/match")).code, 404);
});

test("passenger projection regenerates fixed questions and discards arbitrary internal text", () => {
  const result = service.passengerResult({
    caseId: "CASE-claim", status: "clarification_needed", language: "en",
    clarificationQuestion: "Is the detected object a green bag on the left seat?",
    followUp: { kind: "minor_conflict", field: "seatAreaHint" },
    score: 0.9, best: { category: "bag", colour: "green" }, imageId: "IMAGE-detected",
  });
  assert.deepEqual(result, {
    caseId: "CASE-claim", status: "clarification_needed", language: "en", driverCheckPending: false,
    clarificationQuestion: "Where in the vehicle did you leave it?", safePassengerMessage: null,
  });
});
