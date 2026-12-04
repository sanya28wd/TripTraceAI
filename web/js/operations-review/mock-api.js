import { checkpointCases } from "./fixtures.js";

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

/** @param {ReviewCase} reviewCase */
export function requiresVerification(reviewCase) {
  return reviewCase.isSensitive || reviewCase.requiresHandoverVerification;
}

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
    escalationReason: status === "NEEDS_CLARIFICATION" ? "A passenger follow-up has been requested." : null,
    updatedAt: timestamp,
    audit: [...reviewCase.audit, { actor: payload.reviewerId, action: payload.action, note, handoverVerified, timestamp, status }],
  };
}

/** @param {Pick<Storage, "getItem" | "setItem">} storage @param {() => string} now @returns {ReviewApi} */
export function createMockReviewApi(storage, now) {
  /** @returns {readonly ReviewCase[]} */
  function readCases() {
    const saved = storage.getItem(storageKey);
    return saved === null ? structuredClone(checkpointCases) : JSON.parse(saved);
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
      storage.setItem(storageKey, JSON.stringify(cases.map((entry) => entry.id === id ? updated : entry)));
      return updated;
    },
  };
}
