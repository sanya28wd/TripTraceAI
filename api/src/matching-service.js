"use strict";

/** Applies rule decisions to case statuses, driver alerts and the append-only audit timeline. */

const { randomUUID } = require("node:crypto");
const { withTransaction } = require("./db");
const { appendAuditEvent, getCase, listAuditEvents } = require("./cases-repo");
const { clarificationHook, clarificationQuestion, decide, explain, renderClarification, rulesVersion, scoreMatch, thresholds, weights } = require("./matching-rules");

// Alerts use the Phase 5 driver_alerts table from db.js. Keep these equal to demoDriver/demoVehicle in server.js.
const driverId = "DRIVER-MOCK-001";
const vehicleId = "VEHICLE-MOCK-204";

const overrideDecisions = Object.freeze(["accept_match", "alert_driver", "ask_clarification", "close_no_match", "close_resolved"]);

class WorkflowError extends Error {
  /** @param {number} statusCode @param {string} code @param {string} message */
  constructor(statusCode, code, message) {
    super(message);
    this.name = "WorkflowError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

const requireCase = (db, caseId) => {
  const found = getCase(db, caseId);
  if (found === null) throw new WorkflowError(404, "case_not_found", "No case exists for this ID.");
  return found;
};

const latest = (events, eventType) => events.findLast((event) => event.eventType === eventType) ?? null;
const tripCases = (db, tripId) => db.prepare("SELECT case_id, source_type FROM cases WHERE trip_id = ? ORDER BY created_at, rowid").all(tripId);

/** Records an event and, when status is given, moves the case to it. Call inside a transaction. */
const record = (db, caseId, { eventType, actorType, status = null, note, details = null }, occurredAt) => {
  if (status !== null) db.prepare("UPDATE cases SET status = ?, updated_at = ? WHERE case_id = ?").run(status, occurredAt, caseId);
  appendAuditEvent(db, { caseId, eventType, occurredAt, actorType, status, note, details });
};

/** One entry per detection case: the latest validated description of each of its images. */
const loadEvidence = (db, tripId) => {
  const evidence = [];
  let privacyBlocked = false;
  for (const row of tripCases(db, tripId)) {
    if (row.source_type !== "detection") continue;
    const current = getCase(db, String(row.case_id));
    const events = listAuditEvents(db, current.caseId);
    const byImage = new Map();
    for (const event of events) {
      if (event.eventType === "evidence_described" && event.details?.output) byImage.set(event.details.input.imageId, event);
    }
    if (byImage.size === 0 && latest(events, "privacy_check_failed")) privacyBlocked = true;
    if (current.status === "closed") continue;
    for (const [imageId, event] of byImage) {
      evidence.push({ evidenceCaseId: current.caseId, imageId, evidenceEventId: event.eventId, evidence: event.details.output, status: current.status });
    }
  }
  return { evidence, privacyBlocked };
};

/** True when another open claim on the trip already points to this item. */
const isCompeting = (db, claimCase, evidenceCase) => {
  if (evidenceCase.status === "matched") {
    return latest(listAuditEvents(db, claimCase.caseId), "candidate_matched")?.details?.evidenceCaseId !== evidenceCase.caseId;
  }
  return tripCases(db, claimCase.tripId).some((row) => {
    const otherId = String(row.case_id);
    if (row.source_type !== "passenger_claim" || otherId === claimCase.caseId || getCase(db, otherId).status === "closed") return false;
    const decision = latest(listAuditEvents(db, otherId), "match_decided")?.details;
    return decision?.evidenceCaseId === evidenceCase.caseId && (decision.action === "alert_driver" || decision.reason === "competing_claims");
  });
};

const openAlert = (db, evidenceCaseId) => db
  .prepare("SELECT 1 FROM driver_alerts WHERE case_id = ? AND outcome IS NULL").get(evidenceCaseId);

/**
 * Creates the alert and moves the item case to driver_alerted. Call inside a transaction.
 * The table allows one row per case, so a repeat check reuses the row under a new alert ID;
 * the earlier alert and its outcome stay in the audit timeline.
 */
const createAlert = (db, evidenceCaseId, imageId, actorType, note, occurredAt) => {
  const alertId = `ALERT-${randomUUID()}`;
  const existing = db.prepare("SELECT alert_id, outcome FROM driver_alerts WHERE case_id = ?").get(evidenceCaseId);
  if (existing !== undefined && existing.outcome === null) {
    if (getCase(db, evidenceCaseId).status !== "driver_alerted") {
      record(db, evidenceCaseId, { eventType: "driver_alerted", actorType, status: "driver_alerted", note, details: { alertId: existing.alert_id } }, occurredAt);
    }
    return "already_open";
  }
  const item = listAuditEvents(db, evidenceCaseId)
    .findLast((event) => event.eventType === "evidence_described" && event.details.input.imageId === imageId).details.output;
  const itemJson = JSON.stringify({ category: item.category, colour: item.colour, seatAreaHint: item.seatAreaHint, imageUrl: `/v1/images/${imageId}`, imageAlt: "Redacted photo of the possible item" });
  if (existing === undefined) {
    db.prepare(`INSERT INTO driver_alerts (alert_id, case_id, driver_id, vehicle_id, created_at, updated_at, item_json)
      VALUES (?, ?, ?, ?, ?, ?, ?)`).run(alertId, evidenceCaseId, driverId, vehicleId, occurredAt, occurredAt, itemJson);
  } else {
    db.prepare("UPDATE driver_alerts SET alert_id = ?, created_at = ?, updated_at = ?, read_at = NULL, outcome = NULL, item_json = ? WHERE case_id = ?")
      .run(alertId, occurredAt, occurredAt, itemJson, evidenceCaseId);
  }
  record(db, evidenceCaseId, { eventType: "driver_alerted", actorType, status: "driver_alerted", note, details: { alertId, imageId, previousAlertId: existing?.alert_id ?? null } }, occurredAt);
  return "created";
};

/** Links a secured item to a claim: both cases become matched. Call inside a transaction. */
const markMatched = (db, claimCaseId, evidenceCaseId, actorType, note, extra, occurredAt) => {
  if (getCase(db, evidenceCaseId).status === "secured") {
    record(db, evidenceCaseId, { eventType: "claim_attached", actorType, status: "claim_submitted", note: "Claim attached to the secured item.", details: { claimCaseId } }, occurredAt);
  }
  record(db, evidenceCaseId, { eventType: "candidate_matched", actorType, status: "matched", note, details: { claimCaseId, ...extra } }, occurredAt);
  record(db, claimCaseId, { eventType: "candidate_matched", actorType, status: "matched", note, details: { evidenceCaseId, ...extra } }, occurredAt);
};

const matchView = (db, claimCaseId, details, driverAlert, duplicate) => ({
  caseId: claimCaseId,
  status: getCase(db, claimCaseId).status,
  ...details,
  driverAlert,
  driverCheckPending: details?.action === "alert_driver" && Boolean(openAlert(db, details.evidenceCaseId)),
  duplicate,
});

/**
 * Compares the claim on a passenger_claim case with the detected items of the same trip,
 * then applies the rule outcome. Safe to retry: an unchanged decision writes nothing.
 */
const runMatch = (db, claimCaseId, now = new Date()) => {
  const occurredAt = now.toISOString();
  return withTransaction(db, () => {
    const claimCase = requireCase(db, claimCaseId);
    if (claimCase.sourceType !== "passenger_claim") throw new WorkflowError(409, "not_a_claim_case", "Matching runs on a passenger_claim case.");
    const events = listAuditEvents(db, claimCaseId);
    const claimEvent = latest(events, "claim_parsed");
    if (claimEvent === null) throw new WorkflowError(409, "claim_not_parsed", "Parse the passenger claim before matching.");
    const previous = latest(events, "match_decided")?.details ?? null;
    const unchanged = () => matchView(db, claimCaseId, previous, "unchanged", true);

    if (!["claim_submitted", "clarification_needed"].includes(claimCase.status)) {
      if (previous) return unchanged();
      throw new WorkflowError(409, "match_not_available", `A case in ${claimCase.status} cannot be matched.`);
    }
    if (claimCase.status === "clarification_needed") {
      // Only a newer parsed claim counts as an answer.
      const asked = events.findLastIndex((event) => event.eventType === "clarification_requested");
      if (events.findLastIndex((event) => event.eventType === "claim_parsed") < asked) {
        if (previous) return unchanged();
        throw new WorkflowError(409, "clarification_pending", "Waiting for the passenger's answer.");
      }
      record(db, claimCaseId, { eventType: "clarification_submitted", actorType: "passenger", status: "claim_submitted", note: "Passenger supplied more detail." }, occurredAt);
    }

    const claim = claimEvent.details.output;
    const { evidence, privacyBlocked } = loadEvidence(db, claimCase.tripId);
    const scored = evidence.map((entry) => ({ ...entry, competing: isCompeting(db, claimCase, getCase(db, entry.evidenceCaseId)) }));
    // One candidate per item case, so two photos of one item are not mistaken for two items.
    const perCase = new Map();
    for (const entry of scored) {
      const kept = perCase.get(entry.evidenceCaseId);
      const alone = (item) => (item.evidence.noItem ? -1 : scoreMatch(claim, item.evidence).score);
      const sensitive = entry.evidence.sensitive === true || kept?.evidence.sensitive === true;
      const chosen = !kept || alone(entry) > alone(kept) ? entry : kept;
      perCase.set(entry.evidenceCaseId, { ...chosen, evidence: { ...chosen.evidence, sensitive } });
    }
    const clarificationsAsked = events.filter((event) => event.eventType === "clarification_requested").length;
    const outcome = decide({ claim, candidates: [...perCase.values()], privacyBlocked: privacyBlocked && perCase.size === 0, clarificationsAsked });
    const { best } = outcome;
    const followUpContext = { ...outcome, clarificationsAsked };
    const followUp = outcome.action === "ask_clarification" ? clarificationHook(claim, followUpContext) : null;

    const details = {
      action: outcome.action,
      reason: outcome.reason,
      explanation: explain(best, outcome.reason),
      score: best?.score ?? null,
      breakdown: best?.breakdown ?? [],
      matchingFields: best?.matchingFields ?? [],
      conflictingFields: best?.conflictingFields ?? [],
      evidenceCaseId: best?.evidenceCaseId ?? null,
      evidenceStatus: best?.status ?? null,
      evidenceIds: best ? { imageId: best.imageId, evidenceEventId: best.evidenceEventId, claimEventId: claimEvent.eventId } : { claimEventId: claimEvent.eventId },
      candidates: outcome.ranked.map(({ evidenceCaseId, imageId, score }) => ({ evidenceCaseId, imageId, score })),
      language: claim.language,
      followUp,
      clarificationQuestion: followUp ? clarificationQuestion(claim, followUpContext, claim.language) : null,
      rules: { version: rulesVersion, weights, thresholds },
    };

    const sameAsBefore = previous !== null && claimCase.status === "claim_submitted"
      && previous.evidenceIds.claimEventId === claimEvent.eventId && previous.action === details.action
      && previous.reason === details.reason && previous.evidenceCaseId === details.evidenceCaseId
      && itemStage(previous.evidenceStatus) === itemStage(details.evidenceStatus);
    if (sameAsBefore) return unchanged();

    record(db, claimCaseId, { eventType: "match_decided", actorType: "system", note: details.explanation, details }, occurredAt);
    let driverAlert = "none";

    if (outcome.action === "alert_driver") {
      if (best.status === "detected") driverAlert = createAlert(db, best.evidenceCaseId, best.imageId, "system", "Possible item matched a claim. Driver asked to check and secure it.", occurredAt);
      else if (best.status === "driver_alerted") driverAlert = openAlert(db, best.evidenceCaseId) ? "already_open" : "handled_elsewhere";
      else if (best.status === "secured") {
        driverAlert = "not_needed_item_secured";
        markMatched(db, claimCaseId, best.evidenceCaseId, "system", "Possible match with a secured item. Ownership is not confirmed.", { score: best.score }, occurredAt);
      }
    } else if (outcome.action === "ask_clarification") {
      record(db, claimCaseId, { eventType: "clarification_requested", actorType: "system", status: "clarification_needed", note: details.explanation, details: followUp }, occurredAt);
    } else {
      const review = { manualReviewReason: outcome.reason };
      record(db, claimCaseId, { eventType: "manual_review_requested", actorType: "system", status: "manual_review", note: details.explanation, details: review }, occurredAt);
      if (outcome.reason === "sensitive_item" && best?.status === "secured" && best.score >= thresholds.plausible) {
        record(db, best.evidenceCaseId, { eventType: "manual_review_requested", actorType: "system", status: "manual_review", note: "Sensitive claim attached to the secured item.", details: { ...review, claimCaseId } }, occurredAt);
      }
    }
    return matchView(db, claimCaseId, details, driverAlert, false);
  });
};

/** Sending the alert itself must not make a retry look like a new situation. */
function itemStage(status) { return status === "driver_alerted" ? "detected" : status; }

/** @returns the stored decision for a case, or throws 404. */
const getMatch = (db, caseId) => {
  const found = requireCase(db, caseId);
  const decision = latest(listAuditEvents(db, caseId), "match_decided");
  if (decision === null) throw new WorkflowError(404, "match_not_found", "This case has not been matched yet.");
  return { caseId, status: found.status, decidedAt: decision.occurredAt, ...decision.details };
};

/** Everything the manual-review screen needs: reason, claim fields, evidence fields and last decision. */
const listReviews = (db) => db.prepare("SELECT case_id FROM cases WHERE status = 'manual_review' ORDER BY updated_at, rowid").all().map((row) => {
  const current = getCase(db, String(row.case_id));
  const events = listAuditEvents(db, current.caseId);
  const review = latest(events, "manual_review_requested");
  const match = latest(events, "match_decided")?.details ?? null;
  const evidenceCaseId = current.sourceType === "detection" ? current.caseId : match?.evidenceCaseId ?? null;
  const evidenceEvent = evidenceCaseId === null ? null : latest(listAuditEvents(db, evidenceCaseId), "evidence_described");
  return {
    caseId: current.caseId,
    tripId: current.tripId,
    sourceType: current.sourceType,
    createdAt: current.createdAt,
    updatedAt: current.updatedAt,
    manualReviewReason: review?.details?.manualReviewReason ?? review?.details?.reason ?? null,
    note: review?.note ?? null,
    claim: latest(events, "claim_parsed")?.details?.output ?? null,
    evidenceCaseId,
    evidence: evidenceEvent?.details?.output ?? null,
    imageUrl: evidenceEvent ? `/v1/images/${evidenceEvent.details.input.imageId}` : null,
    match,
  };
});

/** A human decision. Every one stores who, why, what changed and what the rules had said. */
const applyOverride = (db, caseId, { decision, reason, actorId, evidenceCaseId }, now = new Date()) => {
  const occurredAt = now.toISOString();
  return withTransaction(db, () => {
    const current = requireCase(db, caseId);
    const requiredStatus = decision === "close_resolved" ? "matched" : "manual_review";
    if (current.status !== requiredStatus) throw new WorkflowError(409, "override_not_available", `${decision} needs a case in ${requiredStatus}; this case is ${current.status}.`);
    const isClaim = current.sourceType === "passenger_claim";
    const automated = latest(listAuditEvents(db, caseId), "match_decided")?.details ?? null;

    let item = null;
    let imageId = null;
    if (decision === "accept_match" || decision === "alert_driver") {
      const itemId = isClaim ? evidenceCaseId ?? automated?.evidenceCaseId : caseId;
      if (!itemId) throw new WorkflowError(400, "evidence_case_required", "Choose the item case with evidenceCaseId.");
      item = requireCase(db, itemId);
      const described = latest(listAuditEvents(db, item.caseId), "evidence_described");
      if (item.tripId !== current.tripId || item.sourceType !== "detection" || described === null) {
        throw new WorkflowError(409, "invalid_evidence_case", "That case has no usable item evidence for this trip.");
      }
      imageId = described.details.input.imageId;
    }

    const audit = {
      actorId, reason, decision, previousStatus: current.status, evidenceCaseId: item?.caseId ?? null,
      automatedAction: automated?.action ?? null, automatedReason: automated?.reason ?? null,
    };
    record(db, caseId, { eventType: "manual_override", actorType: "operations", note: reason, details: audit }, occurredAt);
    const move = (eventType, status) => record(db, caseId, { eventType, actorType: "operations", status, note: reason, details: { actorId } }, occurredAt);
    let driverAlert = "none";

    if (decision === "ask_clarification") {
      if (!isClaim) throw new WorkflowError(409, "override_not_available", "Only a claim case can be sent back to the passenger.");
      move("clarification_requested", "clarification_needed");
    } else if (decision === "close_no_match" || decision === "close_resolved") {
      move("case_closed", "closed");
    } else if (decision === "alert_driver") {
      if (!["detected", "driver_alerted", "manual_review"].includes(item.status)) {
        throw new WorkflowError(409, "override_not_available", `The item case is ${item.status}, so no driver check can be requested.`);
      }
      // A separate claim case stays in review until the driver reports back.
      driverAlert = createAlert(db, item.caseId, imageId, "operations", reason, occurredAt);
    } else {
      if (!isClaim) throw new WorkflowError(409, "override_not_available", "Accept a match from the claim case.");
      const events = listAuditEvents(db, item.caseId);
      const lastSecured = events.findLastIndex((event) => event.eventType === "item_secured");
      const lostSince = events.slice(lastSecured + 1).some((event) => ["driver_reported_no_item", "driver_requested_help"].includes(event.details?.manualReviewReason ?? event.details?.reason));
      if (lastSecured < 0 || lostSince || !["secured", "manual_review"].includes(item.status)) {
        throw new WorkflowError(409, "item_not_secured", "A match can be accepted only after the driver has secured the item.");
      }
      markMatched(db, caseId, item.caseId, "operations", reason, { actorId }, occurredAt);
    }
    return { caseId, status: getCase(db, caseId).status, driverAlert, override: { ...audit, occurredAt } };
  });
};

/** Call after a driver action is saved: waiting claims on that item are checked again by the same rules. */
const recheckClaims = (db, itemCaseId, now = new Date()) => {
  const itemCase = requireCase(db, itemCaseId);
  for (const row of tripCases(db, itemCase.tripId)) {
    const claimId = String(row.case_id);
    if (row.source_type !== "passenger_claim" || getCase(db, claimId).status !== "claim_submitted") continue;
    const decision = latest(listAuditEvents(db, claimId), "match_decided")?.details;
    if (decision?.evidenceCaseId === itemCaseId) runMatch(db, claimId, now);
  }
};

/** Passenger-safe projection: no score, evidence or internal reason. */
const passengerMessages = {
  en: {
    manual_review: "We know losing something can be stressful. An operations specialist is reviewing your report. You don’t need to send anything else right now.",
    driver_check: "We’ve asked the driver to check for an item. Keep this case reference for updates.",
    received: "Thanks for describing what you left behind. We’ve recorded your report.",
  },
  ar: {
    manual_review: "ندرك أن فقدان غرض قد يكون مزعجًا. يراجع أحد مختصّي العمليات بلاغك. لا يلزمك إرسال أي معلومات إضافية الآن.",
    driver_check: "طلبنا من السائق التحقق من وجود غرض. احتفظ بالرقم المرجعي لمتابعة البلاغ.",
    received: "شكرًا لوصف الغرض الذي تركته. سجّلنا بلاغك.",
  },
};

const passengerResult = (result) => {
  const language = result.language === "ar" ? "ar" : "en";
  const needsReply = result.status === "clarification_needed";
  const driverCheckPending = result.status === "claim_submitted" && result.driverCheckPending === true;
  const messageKey = result.status === "manual_review" ? "manual_review" : driverCheckPending ? "driver_check" : "received";
  return {
    caseId: result.caseId,
    status: result.status,
    language,
    driverCheckPending,
    clarificationQuestion: needsReply ? renderClarification(result.followUp, language) : null,
    safePassengerMessage: needsReply ? null : passengerMessages[language][messageKey],
  };
};

module.exports = { applyOverride, getMatch, listReviews, overrideDecisions, passengerResult, recheckClaims, runMatch, WorkflowError };
