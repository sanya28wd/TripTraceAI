"use strict";

const { randomUUID } = require("node:crypto");
const { appendAuditEvent, getCase } = require("./cases-repo");
const { bytesMatchContentType, isImageContentType, CaseNotFoundError, getServableImage, saveCaseImageTransaction } = require("./images-repo");
const { sha256Hex } = require("./object-store");
const { redactImage } = require("./redaction-client");

/** @typedef {import("node:sqlite").DatabaseSync} DatabaseSync */
/** @typedef {import("./images-repo").StoredImage} StoredImage */
/** @typedef {{caseId: string, contentType: import("./images-repo").ImageContentType, bytes: Uint8Array}} Upload */
/** @typedef {{imageUrl: string, imageAlt: string}} ApprovedCrop */

class DetectionConflictError extends Error {
  constructor() {
    super("This case cannot accept another simulated detection.");
    this.name = "DetectionConflictError";
  }
}

/** @param {DatabaseSync} db @param {string} caseId @param {string} digest @returns {StoredImage|null} */
const replayDetection = (db, caseId, digest) => {
  const row = db.prepare("SELECT image_id, input_sha256 FROM detection_results WHERE case_id = ?").get(caseId);
  if (row === undefined) return null;
  if (row.input_sha256 !== digest) throw new DetectionConflictError();
  const stored = getServableImage(db, String(row.image_id));
  if (stored === null) throw new Error(`Approved image for case ${caseId} is missing.`);
  const { storageKey, ...image } = stored;
  return image;
};

/** @param {DatabaseSync} db @param {string} caseId @returns {void} */
const requireDetectionCase = (db, caseId) => {
  const stored = getCase(db, caseId);
  if (stored === null) throw new CaseNotFoundError(caseId);
  if (stored.sourceType !== "detection" || stored.status !== "detected") throw new DetectionConflictError();
};

/**
 * Runs the provider on approved bytes and publishes its outcome in the image transaction.
 * @param {{db: DatabaseSync, dataDir: string, provider: import("./detection-provider").DetectionProvider,
 * driverId: string, vehicleId: string, resolveApprovedCrop: (result: Extract<import("./detection-provider").DetectionResult, {kind: "candidate"}>, inputSha256: string) => ApprovedCrop}} dependencies
 * @param {Upload} upload
 * @param {Date} now
 * @returns {Promise<StoredImage>}
 */
const saveDetectionUpload = async ({ db, dataDir, provider, driverId, vehicleId, resolveApprovedCrop }, upload, now) => {
  const { caseId } = upload;
  const inputSha256 = sha256Hex(upload.bytes);
  const replay = replayDetection(db, caseId, inputSha256);
  if (replay !== null) return replay;
  requireDetectionCase(db, caseId);

  const redaction = await redactImage(upload);
  const result = redaction.status === "passed" && isImageContentType(redaction.contentType) && bytesMatchContentType(redaction.bytes, redaction.contentType)
    ? await provider({ inputSha256, bytes: redaction.bytes, contentType: redaction.contentType })
    : null;
  try {
    return await saveCaseImageTransaction(db, dataDir, upload, now, async () => redaction, (image) => {
      if (replayDetection(db, caseId, inputSha256) !== null) throw new DetectionConflictError();
      requireDetectionCase(db, caseId);
      if (result === null) throw new Error(`Missing detection result for case ${caseId}.`);

      const occurredAt = image.uploadedAt;
      const status = result.kind === "candidate" ? "driver_alerted" : "closed";
      db.prepare("INSERT INTO detection_results VALUES (?, ?, ?, ?)").run(caseId, image.imageId, inputSha256, JSON.stringify(result));
      db.prepare("UPDATE cases SET status = ?, updated_at = ? WHERE case_id = ?").run(status, occurredAt, caseId);
      if (result.kind === "candidate") {
        const crop = resolveApprovedCrop(result, inputSha256);
        db.prepare(`INSERT INTO driver_alerts (alert_id, case_id, driver_id, vehicle_id, created_at, updated_at, item_json)
          VALUES (?, ?, ?, ?, ?, ?, ?)`).run(`ALERT-${randomUUID()}`, caseId, driverId, vehicleId, occurredAt, occurredAt, JSON.stringify({ ...result.item, ...crop }));
      }
      appendAuditEvent(db, {
        caseId, occurredAt, actorType: "system", status,
        eventType: result.kind === "candidate" ? "driver_alerted" : "detection_no_item",
        note: result.kind === "candidate" ? "Approved item alert assigned to the demo driver." : "Simulated detection found no item.",
        details: { providerVersion: result.providerVersion },
      });
    }, (stored, error) => {
      if (stored.status !== "detected") throw new DetectionConflictError();
      return !error.unavailable;
    });
  } catch (error) {
    if (!(error instanceof DetectionConflictError)) throw error;
    const completed = replayDetection(db, caseId, inputSha256);
    if (completed === null) throw error;
    return completed;
  }
};

module.exports = { DetectionConflictError, saveDetectionUpload };
