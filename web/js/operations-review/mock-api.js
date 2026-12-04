import { checkpointCases } from "./fixtures.js";
import { requiresVerification } from "./policy.js";

/** @typedef {import("./types.js").ReviewApi} ReviewApi */
/** @typedef {import("./types.js").ReviewCase} ReviewCase */
/** @typedef {import("./types.js").ReviewerAction} ReviewerAction */
/** @typedef {import("./types.js").ReviewerDecisionPayload} ReviewerDecisionPayload */

const storageKey = "triptrace.operations-review.v1";
export const demoReviewer = "Demo operator";

/** @type {Readonly<Record<ReviewerAction, import("./types.js").ReviewStatus>>} */
const decisionStatus = {
  ACCEPT_CANDIDATE: "CANDIDATE_CONFIRMED",
  REQUEST_CLARIFICATION: "NEEDS_CLARIFICATION",
  CLOSE_CASE: "CLOSED",
};

/** @param {ReviewCase} reviewCase @param {ReviewerDecisionPayload} payload @param {string} timestamp @returns {ReviewCase} */
function recordDecision(reviewCase, payload, timestamp) {
  if (reviewCase.status === "CLOSED") {
    throw new Error("This case is closed. Select another case to record a decision.");
  }
  const note = payload.note.trim();
  if (!note || note.length > 500) throw new TypeError("Enter a reviewer note between 1 and 500 characters.");
  if (payload.reviewerId !== demoReviewer) throw new TypeError("Use the demo operator to record a checkpoint decision.");
  if (!Object.hasOwn(decisionStatus, payload.action)) throw new TypeError("Select a supported reviewer action.");

  const status = decisionStatus[payload.action];
  const accepting = payload.action === "ACCEPT_CANDIDATE";
  const handoverVerified = accepting && requiresVerification(reviewCase) && payload.handoverVerified === true;
  if (accepting && reviewCase.status === "CANDIDATE_CONFIRMED") {
    throw new Error("An operator already confirmed this candidate.");
  }
  if (accepting && requiresVerification(reviewCase) && !handoverVerified) {
    throw new Error("Verify ownership and handover eligibility before accepting.");
  }
  return {
    ...reviewCase,
    status,
    escalationReason: status === "NEEDS_CLARIFICATION" ? "A clarification request was recorded in this tab." : null,
    updatedAt: timestamp,
    audit: [...reviewCase.audit, { actor: payload.reviewerId, action: payload.action, note, handoverVerified, timestamp, status }],
  };
}

export class InvalidDemoSessionError extends Error {
  constructor() {
    super("Saved demo decisions could not be read.");
    this.name = "InvalidDemoSessionError";
  }
}

/** @param {ReviewCase} reviewCase @param {unknown} entry @returns {ReviewCase} */
function restoreDecision(reviewCase, entry) {
  if (typeof entry !== "object" || entry === null || !("actor" in entry) ||
      entry.actor !== demoReviewer || !("action" in entry) || typeof entry.action !== "string" ||
      !Object.hasOwn(decisionStatus, entry.action) || !("note" in entry) ||
      typeof entry.note !== "string" || !("handoverVerified" in entry) ||
      typeof entry.handoverVerified !== "boolean" || !("timestamp" in entry) ||
      typeof entry.timestamp !== "string" || !Number.isFinite(Date.parse(entry.timestamp))) {
    throw new InvalidDemoSessionError();
  }
  return recordDecision(reviewCase, {
    action: /** @type {ReviewerAction} */ (entry.action),
    note: entry.note,
    handoverVerified: entry.handoverVerified,
    reviewerId: entry.actor,
  }, entry.timestamp);
}

/** @param {unknown} value @returns {ReviewCase[]} */
function restoreCases(value) {
  if (!Array.isArray(value)) throw new InvalidDemoSessionError();
  const seen = new Set();
  return value.map((/** @type {unknown} */ savedCase) => {
    if (typeof savedCase !== "object" || savedCase === null || !("id" in savedCase) ||
        typeof savedCase.id !== "string" || seen.has(savedCase.id) ||
        !("audit" in savedCase) || !Array.isArray(savedCase.audit)) throw new InvalidDemoSessionError();
    const fixture = checkpointCases.find((reviewCase) => reviewCase.id === savedCase.id);
    if (!fixture) throw new InvalidDemoSessionError();
    seen.add(fixture.id);
    return (/** @type {unknown[]} */ (savedCase.audit)).reduce(restoreDecision, fixture);
  });
}

/** @param {Pick<Storage, "getItem" | "setItem">} storage @param {() => string} now @returns {ReviewApi} */
export function createMockReviewApi(storage, now) {
  /** @returns {readonly ReviewCase[]} */
  function readCases() {
    const saved = storage.getItem(storageKey);
    if (saved === null) return structuredClone(checkpointCases);
    try {
      return structuredClone(restoreCases(JSON.parse(saved)));
    } catch {
      throw new InvalidDemoSessionError();
    }
  }

  return {
    async listCases() {
      return readCases();
    },
    async submitDecision(id, payload) {
      const cases = readCases();
      const reviewCase = cases.find((entry) => entry.id === id);
      if (!reviewCase) throw new Error(`Case ${id} is no longer in the review queue. Reload the queue and try again.`);
      const updated = recordDecision(reviewCase, payload, now());
      const nextCases = cases.map((entry) => entry.id === id ? updated : entry);
      storage.setItem(storageKey, JSON.stringify(nextCases.map(({ id: caseId, audit }) => ({ id: caseId, audit }))));
      return updated;
    },
  };
}

/** @param {Pick<Storage, "removeItem">} storage */
export function resetDemoSession(storage) {
  storage.removeItem(storageKey);
}
