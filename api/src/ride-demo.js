"use strict";

// One taxi ride, end to end: a cabin photo before the ride, one after it, a comparison of the two,
// then the passenger's report and only then a driver alert. Both photos are redacted before
// anything else sees them, and only redacted bytes are stored. See docs/ride-demo.md.

const { appendAuditEvent, getCaseTimeline } = require("./cases-repo");
const { withTransaction } = require("./db");
const { detectItems } = require("./detector-client");
const { DetectorUnavailableError } = require("./detection-provider");
const { bytesMatchContentType, isImageContentType, PrivacyBlockedError } = require("./images-repo");
const { newCaseId, newCropId, newImageId } = require("./ids");
const { deleteObject, putObject, sha256Hex } = require("./object-store");
const { redactImage } = require("./redaction-client");
const { createTrip, getTrip } = require("./trips-repo");
const { categories, isSensitiveCategory } = require("./vocabulary");
const { randomUUID } = require("node:crypto");

/** @typedef {import("node:sqlite").DatabaseSync} DatabaseSync */
/** @typedef {import("./detector-client").DetectedItemResult} DetectedItemResult */
/** @typedef {"before" | "after"} RidePhase */

const ridePhases = Object.freeze(["before", "after"]);
const maxDescriptionChars = 500;

class RideNotFoundError extends Error {
  /** @param {string} tripId */
  constructor(tripId) { super(`Trip ${tripId} does not exist.`); this.name = "RideNotFoundError"; }
}

/** The request does not fit where the ride is (e.g. an after photo before the before photo). */
class RideStepError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) { super(message); this.name = "RideStepError"; this.code = code; }
}

/** @param {{x: number, y: number, width: number, height: number}} a @param {{x: number, y: number, width: number, height: number}} b */
const iou = (a, b) => {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  const inter = w * h;
  return inter / (a.width * a.height + b.width * b.height - inter);
};

/**
 * An item in the after photo was already in the cab if the before photo has an item in the
 * same place: same category and overlapping boxes, or any category and almost the same box
 * (the detector may name one bag "backpack" in one photo and "handbag" in the other).
 * The camera does not move between the two photos, so boxes are comparable.
 * @param {DetectedItemResult} item @param {DetectedItemResult[]} before
 */
const wasAlreadyThere = (item, before) => before.some((old) => {
  const overlap = iou(item.boundingBox, old.boundingBox);
  return (old.category === item.category && overlap >= 0.3) || overlap >= 0.6;
});

/**
 * What to do with one left-behind item, by the same rules as the trained-detector provider:
 * sensitive or not high confidence → operations; otherwise the driver may be alerted.
 * @param {DetectedItemResult} item
 * @returns {{route: "driver"} | {route: "operations", reason: "sensitive_item_detected" | "low_confidence_detection"}}
 */
const routeFor = (item) => {
  if (isSensitiveCategory(item.category)) return { route: "operations", reason: "sensitive_item_detected" };
  if (item.confidenceBand !== "high") return { route: "operations", reason: "low_confidence_detection" };
  return { route: "driver" };
};

/** Item facts kept for the ride view: no raw score, no pixels. */
const itemView = (/** @type {DetectedItemResult} */ item) => ({
  category: item.category, detectorClass: item.detectorClass, confidenceBand: item.confidenceBand,
  seatAreaHint: item.seatAreaHint, boundingBox: item.boundingBox,
});

/**
 * @param {{db: DatabaseSync, dataDir: string, driverId: string, vehicleId: string,
 *   detect?: import("./detector-client").DetectItems, redact?: import("./redaction-client").RedactImage}} dependencies
 */
const createRideDemo = ({ db, dataDir, driverId, vehicleId, detect = detectItems, redact = redactImage }) => {
  const photoRow = (/** @type {string} */ tripId, /** @type {RidePhase} */ phase) =>
    db.prepare("SELECT * FROM ride_photos WHERE trip_id = ? AND phase = ?").get(tripId, phase);
  const claimRow = (/** @type {string} */ tripId) => db.prepare("SELECT * FROM ride_claims WHERE trip_id = ?").get(tripId);

  /** @param {string} tripId */
  const requireTrip = (tripId) => {
    if (getTrip(db, tripId) === null) throw new RideNotFoundError(tripId);
  };

  /** @param {Date} now */
  const startRide = (now) => {
    const trip = createTrip(db, now);
    return { ...trip, driverId, vehicleId };
  };

  /**
   * Redacts, detects and stores one cabin photo. After the ride, items that were not in the
   * before photo are what was left behind; if there are any, a detection case is opened, but
   * nobody is alerted until the passenger reports something.
   * @param {string} tripId @param {RidePhase} phase
   * @param {{bytes: Uint8Array, contentType: import("./images-repo").ImageContentType}} upload @param {Date} now
   */
  const takePhoto = async (tripId, phase, upload, now) => {
    requireTrip(tripId);
    if (photoRow(tripId, phase) !== undefined) throw new RideStepError("photo_already_taken", `The ${phase}-ride photo for this trip is already stored.`);
    if (phase === "after" && photoRow(tripId, "before") === undefined) throw new RideStepError("before_photo_missing", "Take the before-ride photo first.");

    const redaction = await redact(upload);
    if (redaction.status !== "passed") throw new PrivacyBlockedError(redaction.reason);
    if (!isImageContentType(redaction.contentType) || !bytesMatchContentType(redaction.bytes, redaction.contentType)) {
      throw new PrivacyBlockedError("redaction_bad_response");
    }
    // The detector only ever sees the redacted photo.
    const outcome = await detect({ bytes: redaction.bytes, contentType: redaction.contentType });
    if (outcome.status === "failed") throw new DetectorUnavailableError(outcome.reason);

    const before = phase === "after" ? JSON.parse(String(photoRow(tripId, "before").detection_json)).items : [];
    const items = outcome.items.map((item) => ({ ...itemView(item), alreadyThere: phase === "after" && wasAlreadyThere(item, before) }));
    const leftBehind = outcome.items.filter((item, index) => phase === "after" && !items[index].alreadyThere);
    // The detector lists items most confident first, so leftBehind[0] is the lead item.
    const driverItems = leftBehind.filter((item) => routeFor(item).route === "driver");

    const photo = await putObject(dataDir, redaction.bytes);
    /** @type {{cropId: string, item: DetectedItemResult, storageKey: string, sizeBytes: number, sha256: string}[]} */
    const crops = [];
    let published = false;
    try {
      // Crops only for items a driver may be shown; written now, referenced from the alert later.
      for (const item of driverItems) crops.push({ cropId: newCropId(), item, ...(await putObject(dataDir, item.cropBytes)) });
      const takenAt = now.toISOString();
      const detection = { modelVersion: outcome.modelVersion, items };
      const caseId = withTransaction(db, () => {
        if (photoRow(tripId, phase) !== undefined) throw new RideStepError("photo_already_taken", `The ${phase}-ride photo for this trip is already stored.`);
        let openedCase = null;
        if (leftBehind.length > 0) {
          openedCase = newCaseId();
          const imageId = newImageId();
          const [lead] = leftBehind;
          db.prepare(`INSERT INTO cases (case_id, trip_id, status, source_type, privacy, created_at, updated_at)
            VALUES (?, ?, 'detected', 'detection', 'passed', ?, ?)`).run(openedCase, tripId, takenAt, takenAt);
          appendAuditEvent(db, {
            caseId: openedCase, eventType: "case_created", occurredAt: takenAt, actorType: "system", status: "detected",
            note: "The after-ride photo shows an item that was not in the before-ride photo. Nobody is alerted until the passenger reports a lost item.",
            details: { leftBehind: leftBehind.map((item) => item.category), alreadyThere: items.filter((item) => item.alreadyThere).map((item) => item.category) },
          });
          db.prepare(`INSERT INTO images (image_id, case_id, content_type, size_bytes, sha256, storage_key, uploaded_at, redaction_status, redaction_report_json)
            VALUES (?, ?, ?, ?, ?, ?, ?, 'passed', ?)`).run(imageId, openedCase, redaction.contentType, photo.sizeBytes, photo.sha256, photo.storageKey, takenAt, JSON.stringify(redaction.report));
          appendAuditEvent(db, {
            caseId: openedCase, eventType: "redaction_passed", occurredAt: takenAt, actorType: "system",
            note: "Sensitive regions were redacted before storage.",
            details: { imageId, policyVersion: redaction.report.policyVersion, detectors: redaction.report.detectors, regionCounts: redaction.report.regionCounts },
          });
          const route = routeFor(lead);
          const result = {
            kind: route.route === "driver" ? "candidate" : "review", ...(route.route === "operations" ? { reason: route.reason } : {}),
            providerVersion: outcome.modelVersion, item: { category: lead.category, colour: "unknown", seatAreaHint: lead.seatAreaHint },
            confidenceBand: lead.confidenceBand, boundingBox: lead.boundingBox, itemCount: leftBehind.length,
          };
          db.prepare("INSERT INTO detection_results VALUES (?, ?, ?, ?)").run(openedCase, imageId, sha256Hex(upload.bytes), JSON.stringify(result));
          for (const crop of crops) {
            db.prepare(`INSERT INTO detection_crops (crop_id, case_id, image_id, storage_key, size_bytes, sha256, created_at)
              VALUES (?, ?, ?, ?, ?, ?, ?)`).run(crop.cropId, openedCase, imageId, crop.storageKey, crop.sizeBytes, crop.sha256, takenAt);
          }
        }
        db.prepare(`INSERT INTO ride_photos (trip_id, phase, storage_key, content_type, size_bytes, sha256, taken_at, redaction_report_json, detection_json, case_id, crops_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
          tripId, phase, photo.storageKey, redaction.contentType, photo.sizeBytes, photo.sha256, takenAt, JSON.stringify(redaction.report),
          JSON.stringify(detection), openedCase, JSON.stringify(crops.map((crop) => ({ cropId: crop.cropId, category: crop.item.category, seatAreaHint: crop.item.seatAreaHint }))),
        );
        return openedCase;
      });
      published = true;
      return { ...getRide(tripId), openedCaseId: caseId };
    } finally {
      if (!published) {
        await deleteObject(dataDir, photo.storageKey);
        for (const crop of crops) await deleteObject(dataDir, crop.storageKey);
      }
    }
  };

  /**
   * The passenger's report, by Trip ID. With a left-behind item of the reported category the
   * driver is alerted with its redacted crop (or operations takes over for a sensitive or
   * uncertain item); with nothing found, operations checks the report. The passenger only ever
   * gets a status message, never the photo.
   * @param {{tripId: string, category: string, description: string}} claim @param {Date} now
   */
  const submitClaim = ({ tripId, category, description }, now) => {
    requireTrip(tripId);
    const after = photoRow(tripId, "after");
    if (after === undefined) throw new RideStepError("ride_not_finished", "This trip has not finished yet. Report a lost item after the ride ends.");
    const occurredAt = now.toISOString();
    return withTransaction(db, () => {
      if (claimRow(tripId) !== undefined) throw new RideStepError("claim_already_submitted", "A lost-item report for this trip was already received.");
      const claimDetails = { category };
      let caseId = after.case_id === null ? null : String(after.case_id);
      /** @type {"driver_alerted" | "manual_review"} */ let outcome;
      if (caseId === null) {
        caseId = newCaseId();
        db.prepare(`INSERT INTO cases (case_id, trip_id, status, source_type, created_at, updated_at)
          VALUES (?, ?, 'claim_submitted', 'passenger_claim', ?, ?)`).run(caseId, tripId, occurredAt, occurredAt);
        appendAuditEvent(db, { caseId, eventType: "claim_submitted", occurredAt, actorType: "passenger", status: "claim_submitted", note: "Passenger reported a lost item for this trip.", details: claimDetails });
        appendAuditEvent(db, {
          caseId, eventType: "manual_review_requested", occurredAt, actorType: "system", status: "manual_review",
          note: "The after-ride photo showed nothing new in the cab, so operations checks the report.", details: { reason: "claim_without_detection" },
        });
        db.prepare("UPDATE cases SET status = 'manual_review', updated_at = ? WHERE case_id = ?").run(occurredAt, caseId);
        outcome = "manual_review";
      } else {
        appendAuditEvent(db, { caseId, eventType: "claim_submitted", occurredAt, actorType: "passenger", note: "Passenger reported a lost item for this trip.", details: claimDetails });
        const left = JSON.parse(String(after.detection_json)).items.filter((item) => !item.alreadyThere);
        const matching = left.find((item) => item.category === category);
        const route = matching === undefined ? { route: "operations", reason: "claim_does_not_match_detection" } : routeFor(matching);
        const crop = matching === undefined ? undefined : JSON.parse(String(after.crops_json)).find((entry) => entry.category === matching.category);
        if (route.route === "driver" && crop !== undefined) {
          const item = { category: matching.category, colour: "unknown", seatAreaHint: matching.seatAreaHint,
            imageUrl: `/v1/images/${crop.cropId}`, imageAlt: `Redacted crop of a possible ${matching.category.replaceAll("_", " ")}` };
          db.prepare(`INSERT INTO driver_alerts (alert_id, case_id, driver_id, vehicle_id, created_at, updated_at, item_json)
            VALUES (?, ?, ?, ?, ?, ?, ?)`).run(`ALERT-${randomUUID()}`, caseId, driverId, vehicleId, occurredAt, occurredAt, JSON.stringify(item));
          db.prepare("UPDATE cases SET status = 'driver_alerted', updated_at = ? WHERE case_id = ?").run(occurredAt, caseId);
          appendAuditEvent(db, {
            caseId, eventType: "driver_alerted", occurredAt, actorType: "system", status: "driver_alerted",
            note: "The passenger's report matches an item the camera found after the ride, so the driver was asked to check.",
          });
          outcome = "driver_alerted";
        } else {
          const reason = route.route === "operations" ? route.reason : "driver_alert_evidence_unavailable";
          const notes = {
            sensitive_item_detected: "The item is sensitive, so operations handles it instead of the driver.",
            low_confidence_detection: "The camera is not confident about the item, so operations checks before any driver alert.",
            claim_does_not_match_detection: "The reported item does not match what the camera found, so operations checks the report.",
            driver_alert_evidence_unavailable: "No approved crop is available for a driver alert, so operations checks the report.",
          };
          db.prepare("UPDATE cases SET status = 'manual_review', updated_at = ? WHERE case_id = ?").run(occurredAt, caseId);
          appendAuditEvent(db, { caseId, eventType: "manual_review_requested", occurredAt, actorType: "system", status: "manual_review", note: notes[reason], details: { reason } });
          outcome = "manual_review";
        }
      }
      db.prepare("INSERT INTO ride_claims (trip_id, case_id, category, description, submitted_at) VALUES (?, ?, ?, ?, ?)")
        .run(tripId, caseId, category, description, occurredAt);
      return {
        tripId, caseId, outcome,
        // Safe passenger wording: never says what the camera saw or whether the item is the passenger's.
        passengerMessage: outcome === "driver_alerted"
          ? "Thank you. The driver of this trip has been asked to check the car. We will update you."
          : "Thank you. Our operations team will review your report and contact you.",
      };
    });
  };

  /** The whole ride for the demo page (operations view: boxes and bands, no raw scores). @param {string} tripId */
  const getRide = (tripId) => {
    const trip = getTrip(db, tripId);
    if (trip === null) throw new RideNotFoundError(tripId);
    const photos = Object.fromEntries(ridePhases.map((phase) => {
      const row = photoRow(tripId, phase);
      if (row === undefined) return [phase, null];
      const report = row.redaction_report_json === null ? null : JSON.parse(String(row.redaction_report_json));
      return [phase, {
        url: `/v1/rides/${encodeURIComponent(tripId)}/photos/${phase}`, takenAt: String(row.taken_at),
        redaction: { regionCounts: report?.regionCounts ?? {} }, detection: JSON.parse(String(row.detection_json)),
      }];
    }));
    const claim = claimRow(tripId);
    const caseId = claim !== undefined ? String(claim.case_id) : photoRow(tripId, "after")?.case_id ?? null;
    const timeline = caseId === null ? null : getCaseTimeline(db, String(caseId));
    const alert = caseId === null ? undefined : db.prepare("SELECT alert_id, outcome, read_at FROM driver_alerts WHERE case_id = ?").get(String(caseId));
    return {
      tripId, startedAt: trip.createdAt, driverId, vehicleId, photos,
      claim: claim === undefined ? null : { category: String(claim.category), description: String(claim.description), submittedAt: String(claim.submitted_at) },
      case: timeline === null ? null : { caseId: timeline.caseId, status: timeline.status, auditTimeline: timeline.auditTimeline },
      alert: alert === undefined ? null : { alertId: String(alert.alert_id), outcome: alert.outcome === null ? null : String(alert.outcome) },
    };
  };

  /** The stored (redacted) photo, or null. @param {string} tripId @param {RidePhase} phase */
  const getPhoto = (tripId, phase) => {
    const row = photoRow(tripId, phase);
    return row === undefined ? null : { storageKey: String(row.storage_key), contentType: String(row.content_type) };
  };

  return { startRide, takePhoto, submitClaim, getRide, getPhoto };
};

/** @param {unknown} value */
const isRideClaim = (value) => typeof value === "object" && value !== null
  && typeof value.tripId === "string" && value.tripId.length > 0 && value.tripId.length <= 64
  && typeof value.category === "string" && categories.includes(value.category)
  && typeof value.description === "string" && value.description.trim().length > 0 && value.description.length <= maxDescriptionChars;

module.exports = { createRideDemo, isRideClaim, iou, maxDescriptionChars, RideNotFoundError, ridePhases, RideStepError, wasAlreadyThere };
