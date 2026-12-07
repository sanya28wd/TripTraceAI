"use strict";

const fs = require("node:fs/promises");
const path = require("node:path");
const { appendAuditEvent, getCase } = require("../src/cases-repo");
const { openDatabase, withTransaction } = require("../src/db");
const { isTripId } = require("../src/ids");
const { bytesMatchContentType, maxImageBytes, recordRedactedImage } = require("../src/images-repo");
const { deleteObject, putObject, sha256Hex } = require("../src/object-store");
const { evidenceFieldNames, validateStrict } = require("../src/structured-schemas");
const { tripExists } = require("../src/trips-repo");
const manifest = require("../mock-data/sample-cases.json");

/** @typedef {import("node:sqlite").DatabaseSync} DatabaseSync */
/** @typedef {import("../src/evidence-describer").EvidenceDescription} EvidenceDescription */
/** @typedef {{caseId: string, tripId: string, bytes: Buffer, evidence: EvidenceDescription}} Sample */

const imageDir = path.join(__dirname, "..", "mock-data", "sample-images");
const contentType = "image/jpeg";
// These synthetic crops were visually checked for sensitive content and re-encoded without metadata.
// The manifest pins the reviewed bytes. Sample approval does not apply to runtime uploads.
const report = {
  policyVersion: "synthetic-sample-privacy-v1",
  detectors: { visual_review: "synthetic-crops-v1" },
  regionCounts: {},
  regions: [],
};

/** @returns {Promise<Sample[]>} */
const loadSamples = async () => {
  const tripIds = new Set();
  const caseIds = new Set();
  return Promise.all(manifest.map(async ({ caseId, tripId, file, sha256, evidence }) => {
    if (!isTripId(tripId) || !/^CASE-SAMPLE-\d{3}$/.test(caseId) || !/^[a-z0-9-]+\.jpg$/.test(file)
        || tripIds.has(tripId) || caseIds.has(caseId)) {
      throw new TypeError(`Invalid or duplicate sample identifiers for ${caseId} (${tripId}, ${file}).`);
    }
    tripIds.add(tripId);
    caseIds.add(caseId);
    const checked = validateStrict(evidenceFieldNames, evidence);
    if (!checked.ok) throw new TypeError(`Invalid evidence description for ${caseId}: ${checked.reason}.`);
    const bytes = await fs.readFile(path.join(imageDir, file));
    if (bytes.length > maxImageBytes || !bytesMatchContentType(bytes, contentType) || sha256Hex(bytes) !== sha256) {
      throw new Error(`Image approval check failed for ${caseId} (${file}). Use the reviewed JPEG from the sample manifest.`);
    }
    return { caseId, tripId, bytes, evidence: /** @type {EvidenceDescription} */ (checked.value) };
  }));
};

/**
 * A collision with an existing trip or case leaves that record and its evidence alone.
 * Recheck both keys under the write lock in case another seeder published while the object was written.
 * @param {DatabaseSync} db
 * @param {string} dataDir
 * @param {Sample} sample
 * @param {Date} now
 * @returns {Promise<boolean>}
 */
const seedCase = async (db, dataDir, { caseId, tripId, bytes, evidence }, now) => {
  if (getCase(db, caseId) || tripExists(db, tripId)) return false;
  const object = await putObject(dataDir, bytes);
  let inserted;
  try {
    inserted = withTransaction(db, () => {
      if (getCase(db, caseId) || tripExists(db, tripId)) return false;
      const occurredAt = now.toISOString();
      db.prepare("INSERT INTO trips (trip_id, created_at) VALUES (?, ?)").run(tripId, occurredAt);
      db.prepare(`INSERT INTO cases (case_id, trip_id, status, source_type, created_at, updated_at)
        VALUES (?, ?, 'detected', 'detection', ?, ?)`).run(caseId, tripId, occurredAt, occurredAt);
      appendAuditEvent(db, {
        caseId, occurredAt, eventType: "case_created", actorType: "system", status: "detected",
        note: "Case created from a synthetic sample image.",
      });
      const { imageId, sha256, sizeBytes } = recordRedactedImage(db, { caseId, contentType, object, report }, now);
      db.prepare(`INSERT INTO detection_results (case_id, image_id, input_sha256, result_json)
        VALUES (?, ?, ?, ?)`).run(caseId, imageId, sha256, JSON.stringify(evidence));
      appendAuditEvent(db, {
        caseId, occurredAt, eventType: "evidence_described", actorType: "system", status: "completed",
        note: "Privacy-reviewed synthetic evidence description recorded.",
        details: {
          input: { imageId, sha256, contentType, sizeBytes, redactionStatus: "passed" },
          output: evidence,
          model: "sample-fixture-v1",
        },
      });
      return true;
    });
  } catch (error) {
    try {
      await deleteObject(dataDir, object.storageKey);
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], `Sample case ${caseId} failed and its object could not be removed.`);
    }
    throw error;
  }
  if (!inserted) await deleteObject(dataDir, object.storageKey);
  return inserted;
};

/** @param {DatabaseSync} db @param {string} dataDir @returns {Promise<{inserted: number, skipped: number}>} */
const seedSampleCases = async (db, dataDir) => {
  const samples = await loadSamples();
  const now = new Date();
  let inserted = 0;
  for (const sample of samples) {
    if (await seedCase(db, dataDir, sample, now)) inserted += 1;
  }
  return { inserted, skipped: samples.length - inserted };
};

const main = async () => {
  const dataDir = process.env.DATA_DIR ?? path.join(__dirname, "..", "storage");
  const db = openDatabase(dataDir);
  try {
    console.log(JSON.stringify({ message: "Sample cases seeded", ...await seedSampleCases(db, dataDir) }));
  } finally {
    db.close();
  }
};

if (require.main === module) main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

module.exports = { seedSampleCases };
