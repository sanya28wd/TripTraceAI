"use strict";

/**
 * Client for the item detector (detector-service/). Only ever send it REDACTED bytes.
 * It never throws: any outage, timeout or malformed reply becomes {status: "failed"}, which
 * the caller records as a failed detection. A failure is never turned into "no_item".
 */

/** @typedef {{x: number, y: number, width: number, height: number}} BoundingBox */
/**
 * @typedef {object} DetectedItemResult
 * @property {string} category taxonomy ID (data/labels/item-taxonomy.md)
 * @property {string} detectorClass
 * @property {number} score raw detector score, kept for audit only
 * @property {"high"|"medium"|"low"} confidenceBand
 * @property {string} seatAreaHint
 * @property {BoundingBox} boundingBox normalised 0-1
 * @property {Buffer} cropBytes JPEG cut from the redacted image
 */
/** @typedef {{status: "item"|"no_item", modelVersion: string, items: DetectedItemResult[]}} DetectionDone */
/** @typedef {{status: "failed", reason: string}} DetectionFailed */
/** @typedef {(input: {bytes: Uint8Array, contentType: string}) => Promise<DetectionDone | DetectionFailed>} DetectItems */

// Categories the detector may report; anything else makes the whole reply invalid.
const detectorCategories = new Set(["phone", "bag", "wallet", "electronics_large", "clothing_accessory", "keys"]);
const bands = new Set(["high", "medium", "low"]);
const seatHints = new Set(["left_seat", "right_seat", "middle_seat", "floor", "seatback_pocket", "unknown"]);
const reasonPattern = /^[a-z_]{1,40}$/;
const versionPattern = /^[A-Za-z0-9._@:-]{1,120}$/;
const jpegSignature = [0xff, 0xd8, 0xff];

/** @param {string} reason @returns {DetectionFailed} */
const failed = (reason) => ({ status: "failed", reason });

/** @param {unknown} value @returns {value is Record<string, unknown>} */
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** @param {unknown} value @returns {value is number} */
const isUnit = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;

/** @param {unknown} raw @returns {DetectedItemResult|null} */
const parseItem = (raw) => {
  if (!isObject(raw) || !isObject(raw.boundingBox) || !isObject(raw.crop)) return null;
  const { category, detectorClass, score, confidenceBand, seatAreaHint, boundingBox, crop } = raw;
  if (typeof category !== "string" || !detectorCategories.has(category)) return null;
  if (typeof detectorClass !== "string" || !/^[a-z_]{1,30}$/.test(detectorClass)) return null;
  if (!isUnit(score) || typeof confidenceBand !== "string" || !bands.has(confidenceBand)) return null;
  if (typeof seatAreaHint !== "string" || !seatHints.has(seatAreaHint)) return null;
  const box = { x: boundingBox.x, y: boundingBox.y, width: boundingBox.width, height: boundingBox.height };
  if (!Object.values(box).every(isUnit)) return null;
  if (crop.contentType !== "image/jpeg" || typeof crop.base64 !== "string") return null;
  const cropBytes = Buffer.from(crop.base64, "base64");
  if (cropBytes.byteLength <= jpegSignature.length || !jpegSignature.every((byte, index) => cropBytes[index] === byte)) return null;
  return {
    category, detectorClass, score, seatAreaHint, cropBytes,
    confidenceBand: /** @type {"high"|"medium"|"low"} */ (confidenceBand),
    boundingBox: /** @type {BoundingBox} */ (box),
  };
};

/** @type {DetectItems} */
const detectItems = async ({ bytes, contentType }) => {
  const baseUrl = process.env.DETECTOR_URL ?? "http://detector:8200";
  const timeoutMs = Number(process.env.DETECTOR_TIMEOUT_MS ?? 30000);
  let response;
  try {
    response = await fetch(`${baseUrl}/v1/detect`, {
      method: "POST",
      headers: { "Content-Type": contentType },
      body: bytes,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return failed("detector_unavailable");
  }
  /** @type {unknown} */ let payload;
  try {
    payload = await response.json();
  } catch {
    return failed("detector_bad_response");
  }
  if (!isObject(payload)) return failed("detector_bad_response");
  if (!response.ok || (payload.status !== "item" && payload.status !== "no_item")) {
    return failed(typeof payload.reason === "string" && reasonPattern.test(payload.reason) ? payload.reason : "detector_failed");
  }
  if (typeof payload.modelVersion !== "string" || !versionPattern.test(payload.modelVersion) || !Array.isArray(payload.items)) {
    return failed("detector_bad_response");
  }
  const items = payload.items.map(parseItem);
  if (items.some((item) => item === null)) return failed("detector_bad_response");
  // "no_item" never carries items, and "item" always does.
  if ((payload.status === "item") !== (items.length > 0)) return failed("detector_bad_response");
  return { status: payload.status, modelVersion: payload.modelVersion, items: /** @type {DetectedItemResult[]} */ (items) };
};

module.exports = { detectItems, detectorCategories };
