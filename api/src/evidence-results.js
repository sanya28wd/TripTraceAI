"use strict";

const { listAuditEvents } = require("./cases-repo");
const { listCaseImages } = require("./images-repo");

/** @param {import("node:sqlite").DatabaseSync} db */
const listEvidenceResults = (db) => db.prepare(`
  SELECT case_id, trip_id FROM cases
  WHERE EXISTS (
    SELECT 1 FROM audit_events
    WHERE audit_events.case_id = cases.case_id
      AND event_type IN ('image_uploaded', 'privacy_check_failed')
  )
  ORDER BY updated_at DESC, case_id
`).all().map((row) => {
  const caseId = String(row.case_id);
  const events = listAuditEvents(db, caseId);
  const images = listCaseImages(db, caseId);
  const attempt = events.findLast((event) => ["image_uploaded", "privacy_check_failed"].includes(event.eventType));
  const image = images.find((stored) => stored.imageId === attempt?.details?.imageId);
  const redaction = events.findLast((event) => event.eventType === "redaction_passed" && event.details?.imageId === image?.imageId);
  const description = image && events.findLast((event) => event.eventType === "evidence_described" && event.details?.input?.imageId === image.imageId);
  const evidence = description?.details?.output;
  const simulatedRow = image && db.prepare("SELECT result_json FROM detection_results WHERE case_id = ? AND image_id = ?").get(caseId, image.imageId);
  const simulated = simulatedRow ? JSON.parse(String(simulatedRow.result_json)) : null;
  const detection = evidence
    ? { status: evidence.noItem ? "no_item" : "item", modelVersion: description.details.model, items: evidence.noItem ? [] : [{ ...evidence, crop: null }] }
    : simulated
      ? { status: simulated.kind === "no_item" ? "no_item" : "simulated", modelVersion: simulated.providerVersion, category: simulated.item?.category, items: [] }
      : { status: "not_run", items: [] };
  return {
    caseId,
    tripId: String(row.trip_id),
    uploadedAt: attempt?.occurredAt,
    redaction: {
      status: image ? "passed" : "failed",
      maskedRegions: redaction?.details?.regionCounts ?? null,
    },
    detection,
    evidenceImage: image ? { url: image.url, alt: "Privacy-approved evidence image" } : null,
    auditTimeline: events.map(({ eventType, actorType, occurredAt }) => ({ eventType, actorType, occurredAt })),
  };
});

module.exports = { listEvidenceResults };
