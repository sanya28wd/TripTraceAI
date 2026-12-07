"use strict";

const { randomUUID } = require("node:crypto");
const { appendAuditEvent, getCase } = require("./cases-repo");
const { bytesMatchContentType, isImageContentType, CaseNotFoundError, getServableImage, saveCaseImageTransaction } = require("./images-repo");
const { newCropId } = require("./ids");
const { deleteObject, putObject, sha256Hex } = require("./object-store");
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

const nextStatus = Object.freeze({ candidate: "driver_alerted", review: "manual_review", no_item: "closed" });

/** The stored result: everything the provider said except crop bytes, which live in the object store. */
const storedResult = (/** @type {import("./detection-provider").DetectionResult} */ result) => {
  if (result.kind !== "candidate" || result.crop === undefined) return result;
  const { crop, ...rest } = result;
  return rest;
};

/**
 * Runs the provider on approved bytes and publishes its outcome in the image transaction.
 * A candidate alerts the driver; "review" moves the case to manual_review with no alert;
 * "no_item" closes it. A provider crop (cut from the redacted image) is written before the
 * transaction and deleted again if nothing is published.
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
  const crop = result?.kind === "candidate" && result.crop !== undefined
    ? { cropId: newCropId(), ...(await putObject(dataDir, result.crop.bytes)) }
    : null;
  let cropInserted = false;
  let cropPublished = false;
  try {
    const image = await saveCaseImageTransaction(db, dataDir, upload, now, async () => redaction, (image) => {
      if (replayDetection(db, caseId, inputSha256) !== null) throw new DetectionConflictError();
      requireDetectionCase(db, caseId);
      if (result === null) throw new Error(`Missing detection result for case ${caseId}.`);

      const occurredAt = image.uploadedAt;
      const status = nextStatus[result.kind];
      db.prepare("INSERT INTO detection_results VALUES (?, ?, ?, ?)").run(caseId, image.imageId, inputSha256, JSON.stringify(storedResult(result)));
      db.prepare("UPDATE cases SET status = ?, updated_at = ? WHERE case_id = ?").run(status, occurredAt, caseId);
      if (result.kind === "candidate") {
        /** @type {ApprovedCrop} */ let approved;
        if (crop === null) {
          approved = resolveApprovedCrop(result, inputSha256);
        } else {
          db.prepare(`INSERT INTO detection_crops (crop_id, case_id, image_id, storage_key, size_bytes, sha256, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)`).run(crop.cropId, caseId, image.imageId, crop.storageKey, crop.sizeBytes, crop.sha256, occurredAt);
          approved = { imageUrl: `/v1/images/${crop.cropId}`, imageAlt: `Redacted crop of a possible ${result.item.category.replaceAll("_", " ")}` };
          cropInserted = true;
        }
        db.prepare(`INSERT INTO driver_alerts (alert_id, case_id, driver_id, vehicle_id, created_at, updated_at, item_json)
          VALUES (?, ?, ?, ?, ?, ?, ?)`).run(`ALERT-${randomUUID()}`, caseId, driverId, vehicleId, occurredAt, occurredAt, JSON.stringify({ ...result.item, ...approved }));
      }
      const providerDetails = { providerVersion: result.providerVersion };
      if (result.kind === "candidate") {
        appendAuditEvent(db, { caseId, occurredAt, actorType: "system", status, eventType: "driver_alerted", note: "Approved item alert assigned to the demo driver.", details: providerDetails });
      } else if (result.kind === "review") {
        appendAuditEvent(db, {
          caseId, occurredAt, actorType: "system", status, eventType: "manual_review_requested",
          note: result.reason === "sensitive_item_detected"
            ? "The detector found a sensitive item, so operations reviews it before any driver alert."
            : "The detector is not confident about the item, so operations reviews it before any driver alert.",
          details: { ...providerDetails, reason: result.reason },
        });
      } else {
        appendAuditEvent(db, { caseId, occurredAt, actorType: "system", status, eventType: "detection_no_item", note: "Detection found no item.", details: providerDetails });
      }
    }, (stored, error) => {
      if (stored.status !== "detected") throw new DetectionConflictError();
      return !error.unavailable;
    });
    // Only now has the transaction that references the crop committed.
    cropPublished = cropInserted;
    return image;
  } catch (error) {
    if (!(error instanceof DetectionConflictError)) throw error;
    const completed = replayDetection(db, caseId, inputSha256);
    if (completed === null) throw error;
    return completed;
  } finally {
    // An unpublished crop has no row pointing at it; remove its file.
    if (crop !== null && !cropPublished) await deleteObject(dataDir, crop.storageKey);
  }
};

module.exports = { DetectionConflictError, saveDetectionUpload };
