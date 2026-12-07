"use strict";

const { detectItems } = require("./detector-client");
const { isSensitiveCategory } = require("./vocabulary");

/** @typedef {{category: string, colour: string, seatAreaHint: string}} CandidateItem */
/** @typedef {{x: number, y: number, width: number, height: number}} BoundingBox */
/** @typedef {{bytes: Buffer, contentType: "image/jpeg"}} ItemCrop */
/**
 * "candidate" alerts the driver. "review" sends the case to operations without an alert (a
 * sensitive item, or one the detector is not confident about). "no_item" closes the case.
 * The model provider adds confidenceBand, boundingBox, itemCount and a crop cut from the
 * redacted image; the crop is stored by detection-upload and never written into result_json.
 * @typedef {{kind: "candidate", providerVersion: string, item: CandidateItem, confidence?: number, confidenceBand?: string, boundingBox?: BoundingBox, itemCount?: number, crop?: ItemCrop}
 *   | {kind: "review", providerVersion: string, reason: "sensitive_item_detected" | "low_confidence_detection", item: CandidateItem, confidenceBand: string, boundingBox: BoundingBox, itemCount: number}
 *   | {kind: "no_item", providerVersion: string}} DetectionResult
 */
/** @typedef {{inputSha256: string, bytes: Uint8Array, contentType: import("./images-repo").ImageContentType}} ApprovedDetectionInput */
/** @typedef {(input: ApprovedDetectionInput) => Promise<DetectionResult>} DetectionProvider */

const bagFixtureDigest = "6f04849b0319b353983ee66b437e24d29d96d369e4914178c71224fc8433747b";

const emptySeatFixtureDigest = "e54f4e1a68fdec8b3aa760a47bcb074562bf2b656879c871679da536664f0598";

class UnsupportedFixtureError extends Error {
  constructor() {
    super("This image is not an approved Phase 5 demo fixture.");
    this.name = "UnsupportedFixtureError";
  }
}

/** The detector could not give a result. Nothing is published, so the same upload can be retried. */
class DetectorUnavailableError extends Error {
  /** @param {string} reason */
  constructor(reason) {
    super(`Item detection is unavailable: ${reason}.`);
    this.name = "DetectorUnavailableError";
    this.reason = reason;
  }
}

/** @type {DetectionProvider} */
const simulateDetection = async ({ inputSha256 }) => {
  if (inputSha256 === emptySeatFixtureDigest) return { kind: "no_item", providerVersion: "simulation-v1" };
  if (inputSha256 !== bagFixtureDigest) throw new UnsupportedFixtureError();
  return {
    kind: "candidate",
    providerVersion: "simulation-v1",
    item: { category: "bag", colour: "black", seatAreaHint: "right_seat" },
  };
};

/**
 * The trained detector (detector-service/). Only the most confident item decides the route:
 * high confidence and not sensitive → driver alert; sensitive or not high → operations review.
 * Colour is not detected, so it is "unknown".
 * @param {import("./detector-client").DetectItems} [detect] injectable for tests
 * @returns {DetectionProvider}
 */
const createModelDetection = (detect = detectItems) => async ({ bytes, contentType }) => {
  const outcome = await detect({ bytes, contentType });
  if (outcome.status === "failed") throw new DetectorUnavailableError(outcome.reason);
  if (outcome.status === "no_item") return { kind: "no_item", providerVersion: outcome.modelVersion };
  const [lead] = outcome.items;
  const item = { category: lead.category, colour: "unknown", seatAreaHint: lead.seatAreaHint };
  const shared = { providerVersion: outcome.modelVersion, item, confidenceBand: lead.confidenceBand, boundingBox: lead.boundingBox, itemCount: outcome.items.length };
  if (isSensitiveCategory(lead.category)) return { kind: "review", reason: "sensitive_item_detected", ...shared };
  if (lead.confidenceBand !== "high") return { kind: "review", reason: "low_confidence_detection", ...shared };
  return { kind: "candidate", ...shared, confidence: lead.score, crop: { bytes: lead.cropBytes, contentType: "image/jpeg" } };
};

module.exports = { createModelDetection, DetectorUnavailableError, simulateDetection, UnsupportedFixtureError };
