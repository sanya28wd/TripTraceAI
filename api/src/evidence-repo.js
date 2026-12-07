"use strict";

const { getCase, getCaseTimeline } = require("./cases-repo");

/** @typedef {import("node:sqlite").DatabaseSync} DatabaseSync */

/** @param {Record<string, number>|undefined} counts redaction report regionCounts */
const maskedRegions = (counts) => ({
  faces: Number(counts?.face ?? 0), licensePlates: Number(counts?.license_plate ?? 0),
  screens: Number(counts?.screen ?? 0), documents: Number(counts?.document ?? 0),
});

/**
 * The evidence record (docs/phase-4-evidence-contract.md) for one detection case, or null when
 * the case has no stored detection and no privacy block. Built only from stored rows: raw
 * scores and boxes are not returned, and the only image URL is the redacted crop on an alert.
 * Operations view: passenger screens must not use it.
 * @param {DatabaseSync} db @param {string} caseId @returns {object|null}
 */
const getCaseEvidence = (db, caseId) => {
  const storedCase = getCase(db, caseId);
  const timeline = getCaseTimeline(db, caseId);
  if (storedCase === null || timeline === null) return null;
  const base = { caseId, tripId: storedCase.tripId, auditTimeline: timeline.auditTimeline };

  const row = db.prepare(`SELECT d.result_json, i.uploaded_at, i.redaction_report_json, a.item_json FROM detection_results d
    JOIN images i USING (image_id) LEFT JOIN driver_alerts a ON a.case_id = d.case_id WHERE d.case_id = ?`).get(caseId);
  if (row !== undefined) {
    const result = JSON.parse(String(row.result_json));
    const report = row.redaction_report_json === null ? null : JSON.parse(String(row.redaction_report_json));
    const uploadedAt = String(row.uploaded_at);
    const alertItem = row.item_json === null ? null : JSON.parse(String(row.item_json));
    // The two-fixture simulation is an approved candidate with no score; it reads as high confidence.
    const band = result.confidenceBand ?? (result.providerVersion === "simulation-v1" ? "high" : null);
    return {
      ...base,
      uploadedAt,
      redaction: { status: "passed", maskedRegions: maskedRegions(report?.regionCounts), failureReason: null, checkedAt: uploadedAt },
      detection: result.kind === "no_item"
        ? { status: "no_item", modelVersion: result.providerVersion, items: [] }
        : {
          status: "item",
          modelVersion: result.providerVersion,
          items: [{
            ...result.item,
            confidenceBand: band,
            crop: alertItem === null ? null : { url: alertItem.imageUrl, alt: alertItem.imageAlt },
          }],
        },
    };
  }

  const blocked = timeline.auditTimeline.filter((event) => event.eventType === "privacy_check_failed").at(-1);
  if (blocked === undefined) return null;
  return {
    ...base,
    uploadedAt: blocked.occurredAt,
    redaction: { status: "failed", maskedRegions: null, failureReason: blocked.details?.reason ?? "redaction_failed", checkedAt: blocked.occurredAt },
    detection: { status: "not_run", modelVersion: null, items: [] },
  };
};

/**
 * Latest evidence for recent detection cases that have a result or a privacy block, newest first.
 * @param {DatabaseSync} db @param {number} limit @returns {object[]}
 */
const listEvidence = (db, limit) => db
  .prepare(`SELECT case_id FROM cases WHERE source_type = 'detection' AND (privacy = 'failed'
    OR case_id IN (SELECT case_id FROM detection_results)) ORDER BY updated_at DESC, rowid DESC LIMIT ?`)
  .all(limit)
  .map((row) => getCaseEvidence(db, String(row.case_id)))
  .filter((record) => record !== null);

module.exports = { getCaseEvidence, listEvidence };
