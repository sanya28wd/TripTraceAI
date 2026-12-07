/** @typedef {import("./types.js").ReviewApi} ReviewApi */
/** @typedef {import("./types.js").ReviewCase} ReviewCase */
/** @typedef {import("./types.js").ReviewerAction} ReviewerAction */
/** @typedef {{category: string, colour: string|null, seatAreaHint: string, sensitive: boolean}} Description */
/** @typedef {{caseId: string, tripId: string, createdAt: string, updatedAt: string, sourceType: string, evidenceCaseId: string|null, manualReviewReason: string|null, note: string|null, claim: Description|null, evidence: Description|null}} ReviewRecord */

const decisions = {
  ACCEPT_CANDIDATE: "accept_match",
  REQUEST_CLARIFICATION: "ask_clarification",
  CLOSE_CASE: "close_no_match",
};

/** @param {string} url @param {RequestInit} options @returns {Promise<unknown>} */
async function request(url, options) {
  const response = await fetch(url, options);
  const body = await response.json();
  if (!response.ok) throw new Error(body.message ?? `Review request failed (HTTP ${response.status}).`);
  return body;
}

/** @param {ReviewRecord} record @returns {ReviewCase} */
function toCase(record) {
  const category = record.evidence?.category ?? record.claim?.category ?? "unknown";
  const label = category.replaceAll("_", " ");
  const comparisons = [
    { label: "Category", claim: record.claim?.category ?? "Unknown", found: record.evidence?.category ?? "Unknown" },
    { label: "Colour", claim: record.claim?.colour ?? "Unknown", found: record.evidence?.colour ?? "Unknown" },
    { label: "Seat area", claim: record.claim?.seatAreaHint ?? "Unknown", found: record.evidence?.seatAreaHint ?? "Unknown" },
  ];
  return {
    id: record.caseId,
    tripId: record.tripId,
    itemCategory: category,
    itemCategoryLabel: label,
    itemLabel: label === "unknown" ? "Unidentified item" : label,
    status: "MANUAL_REVIEW_REQUIRED",
    escalationReason: record.manualReviewReason?.replaceAll("_", " ") ?? record.note,
    isSensitive: Boolean(record.claim?.sensitive || record.evidence?.sensitive),
    requiresHandoverVerification: true,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    evidence: { comparisons, redactedFields: [], foundAt: null, foundContext: comparisons[2].found },
    explanation: { score: null, summaryReason: record.note ?? "This case needs a reviewer decision.", attributeBreakdown: [], conflicts: [] },
    audit: [],
  };
}

/** @returns {ReviewApi} */
export function createLiveReviewApi() {
  /** @type {Map<string, ReviewRecord>} */
  const queue = new Map();
  return {
    async listCases() {
      const { reviews } = /** @type {{reviews: ReviewRecord[]}} */ (await request("/v1/reviews", {}));
      queue.clear();
      for (const record of reviews) queue.set(record.caseId, record);
      return reviews.map(toCase);
    },
    async submitDecision(id, payload) {
      const record = queue.get(id);
      if (!record) throw new Error("Refresh the queue before submitting a decision for this case.");
      const { status, override } = /** @type {{status: string, override: {actorId: string, reason: string, occurredAt: string}}} */ (await request(`/v1/cases/${encodeURIComponent(id)}/override`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision: decisions[payload.action], reason: payload.note, actorId: payload.reviewerId }),
      }));
      /** @type {ReviewCase["status"]} */
      const viewStatus = status === "matched" ? "CANDIDATE_CONFIRMED" : status === "clarification_needed" ? "NEEDS_CLARIFICATION" : "CLOSED";
      queue.delete(id);
      return {
        ...toCase(record),
        status: viewStatus,
        updatedAt: override.occurredAt,
        audit: [{ actor: override.actorId, action: payload.action, note: override.reason, timestamp: override.occurredAt, status: viewStatus, handoverVerified: payload.handoverVerified }],
      };
    },
  };
}
