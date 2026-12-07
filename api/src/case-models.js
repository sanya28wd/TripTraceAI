"use strict";

const { appendAuditEvent, getCase, listAuditEvents } = require("./cases-repo");
const { callClaimModel } = require("./llm-client");
const { readServableImage } = require("./images-repo");
const { sha256Hex } = require("./object-store");
const { claimExtractionFields, evidenceFieldNames, validateStrict } = require("./structured-schemas");

/** @typedef {import("node:sqlite").DatabaseSync} DatabaseSync */
/** @typedef {typeof import("./claim-parser").parseClaim} ParseClaim */
/** @typedef {typeof import("./evidence-describer").describeEvidence} DescribeEvidence */
/** @typedef {{status: "ok", routingHint: string, promptVersion: string, model: string}} ModelMetadata */
/** @typedef {{status: "failed", reason: string}} ModelFailure */

const claimAudit = {
  successEvent: "claim_parsed",
  failureEvent: "claim_parse_failed",
  successNote: "Passenger claim was parsed and validated.",
  failureNote: "Passenger claim parsing did not complete.",
  invalidNote: "Passenger claim failed output validation.",
  invalidReason: "invalid_claim_schema",
};

const evidenceAudit = {
  successEvent: "evidence_described",
  failureEvent: "evidence_description_failed",
  successNote: "Evidence image was described and validated.",
  failureNote: "Evidence description did not complete.",
  invalidNote: "Evidence description failed output validation.",
  invalidReason: "invalid_evidence_schema",
};

/**
 * Validates model output at the case seam, including when using an injected adapter.
 * The audit stores input metadata rather than raw report text or image bytes.
 * @template {ModelMetadata} Result
 * @param {DatabaseSync} db
 * @param {{ caseId: string, input: Record<string, unknown>, audit: typeof claimAudit, fieldNames: readonly string[],
 *   invoke: () => Promise<Result | ModelFailure>, outputOf: (result: Result) => unknown }} operation
 * @returns {Promise<({status: "ok", output: Record<string, unknown>} & Omit<ModelMetadata, "status">) | ModelFailure | {status: "invalid_output"}>}
 */
const runCaseModel = async (db, { caseId, input, audit, fieldNames, invoke, outputOf }) => {
  const event = { caseId, occurredAt: new Date().toISOString(), actorType: "model" };
  /** @type {Result | ModelFailure} */
  let outcome;
  try {
    outcome = await invoke();
  } catch {
    outcome = { status: "failed", reason: "model_error" };
  }

  if (outcome.status === "failed") {
    appendAuditEvent(db, {
      ...event, eventType: audit.failureEvent, status: "failed", note: audit.failureNote,
      details: { input, reason: outcome.reason },
    });
    return outcome;
  }

  const checked = validateStrict(fieldNames, outputOf(outcome));
  if (!checked.ok) {
    appendAuditEvent(db, {
      ...event, eventType: audit.failureEvent, status: "failed", note: audit.invalidNote,
      details: { input, reason: audit.invalidReason },
    });
    return { status: "invalid_output" };
  }

  const { routingHint, promptVersion, model } = outcome;
  const result = { output: checked.value, routingHint, promptVersion, model };
  appendAuditEvent(db, {
    ...event, eventType: audit.successEvent, status: "completed", note: audit.successNote,
    details: { input, ...result },
  });
  return { status: "ok", ...result };
};

/** @param {{db: DatabaseSync, dataDir: string, parseClaimService: ParseClaim, describeEvidenceService: DescribeEvidence}} dependencies */
const createCaseModels = ({ db, dataDir, parseClaimService, describeEvidenceService }) => {
  /**
   * @param {string} caseId
   * @param {string} description
   */
  const parse = async (caseId, description) => {
    const current = getCase(db, caseId);
    if (current === null) return /** @type {const} */ ({ status: "case_not_found" });
    const events = current.status === "clarification_needed" ? listAuditEvents(db, caseId) : [];
    const requestIndex = events.findLastIndex((event) => event.eventType === "clarification_requested");
    const requested = events[requestIndex];
    const previous = requested && events.slice(0, requestIndex).findLast((event) => event.eventType === "claim_parsed");
    const followUp = previous && requested ? {
      claim: previous.details.output,
      field: requested.details?.field ?? "general",
    } : null;
    const result = await runCaseModel(db, {
      caseId,
      input: { sha256: sha256Hex(Buffer.from(description, "utf8")), characterCount: description.length },
      audit: claimAudit,
      fieldNames: claimExtractionFields,
      invoke: () => parseClaimService(description, callClaimModel, followUp),
      outputOf: (outcome) => outcome.claim,
    });
    if (result.status !== "ok") return result;
    const { status, output, ...metadata } = result;
    return { status, payload: { caseId, claim: output, ...metadata } };
  };

  /**
   * @param {string} caseId
   * @param {string} imageId
   */
  const describe = async (caseId, imageId) => {
    if (getCase(db, caseId) === null) return /** @type {const} */ ({ status: "case_not_found" });
    /** @type {Awaited<ReturnType<typeof readServableImage>>} */
    let storedImage;
    try {
      storedImage = await readServableImage(db, dataDir, imageId);
    } catch {
      return /** @type {const} */ ({ status: "image_read_failed" });
    }
    if (storedImage === null || storedImage.image.caseId !== caseId) {
      return /** @type {const} */ ({ status: "image_not_found" });
    }

    const { image, bytes } = storedImage;
    const result = await runCaseModel(db, {
      caseId,
      input: {
        imageId: image.imageId, sha256: image.sha256, contentType: image.contentType,
        sizeBytes: image.sizeBytes, redactionStatus: "passed",
      },
      audit: evidenceAudit,
      fieldNames: evidenceFieldNames,
      invoke: () => describeEvidenceService({ bytes, contentType: image.contentType }),
      outputOf: (outcome) => outcome.evidence,
    });
    if (result.status !== "ok") return result;
    const { status, output, ...metadata } = result;
    return { status, payload: { caseId, imageId: image.imageId, evidence: output, ...metadata } };
  };

  return { parse, describe };
};

module.exports = { createCaseModels };
