/** @typedef {import("./types.js").ReviewCase} ReviewCase */
/** @typedef {import("./types.js").ReviewStatus} ReviewStatus */

const dateFormat = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Dubai",
});

/** @type {Readonly<Record<ReviewStatus, {label: string, tone: string}>>} */
export const statuses = {
  CANDIDATE_MATCHED: { label: "Candidate match", tone: "ok" },
  CANDIDATE_CONFIRMED: { label: "Candidate confirmed", tone: "ok" },
  NEEDS_CLARIFICATION: { label: "Needs clarification", tone: "info" },
  MANUAL_REVIEW_REQUIRED: { label: "Human review required", tone: "warn" },
  CLOSED: { label: "Closed", tone: "neutral" },
};

/** @param {string} id */
export function byId(id) {
  const element = document.getElementById(id);
  if (!element) throw new Error(`Missing operations review element #${id}`);
  return element;
}

/** @template {keyof HTMLElementTagNameMap} Tag
 * @param {Tag} tag @param {string} text */
export function elementWithText(tag, text) {
  const element = document.createElement(tag);
  element.textContent = text;
  return element;
}

/** @param {string} timestamp */
export function formatDate(timestamp) {
  return `${dateFormat.format(new Date(timestamp))} GST`;
}

/** @param {HTMLElement} element @param {ReviewStatus} status */
function renderStatus(element, status) {
  const { label, tone } = statuses[status];
  element.textContent = label;
  element.dataset.tone = tone;
}

/** @param {readonly ReviewCase[]} cases @param {(id: string) => void} selectCase */
export function renderQueue(cases, selectCase) {
  byId("review-queue").replaceChildren(...cases.map((reviewCase) => {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "queue-case";
    button.dataset.caseId = reviewCase.id;
    button.setAttribute("aria-pressed", "false");
    const reference = elementWithText("span", reviewCase.id);
    reference.className = "queue-reference mono";
    const label = elementWithText("strong", reviewCase.itemLabel);
    const status = document.createElement("span");
    renderStatus(status, reviewCase.status);
    status.className = "queue-status";
    button.append(reference, label, status);
    button.addEventListener("click", () => selectCase(reviewCase.id));
    item.append(button);
    return item;
  }));
}

/** @param {ReviewCase} reviewCase */
export function renderCase(reviewCase) {
  byId("review-queue").querySelectorAll("button").forEach((button) => {
    button.setAttribute("aria-pressed", String(button.dataset.caseId === reviewCase.id));
  });
  byId("case-reference").textContent = `${reviewCase.id} / ${reviewCase.tripId}`;
  byId("case-title").textContent = reviewCase.itemLabel;
  byId("case-category").textContent = reviewCase.itemCategoryLabel;
  renderStatus(byId("case-status"), reviewCase.status);
  renderBanner(reviewCase);
  renderEvidence(reviewCase.evidence);
  renderExplanation(reviewCase.explanation);
}

/** @param {ReviewCase} reviewCase */
function renderBanner(reviewCase) {
  const banner = byId("review-banner");
  banner.hidden = reviewCase.escalationReason === null;
  if (banner.hidden) return;

  const manual = reviewCase.isSensitive || reviewCase.requiresHandoverVerification || reviewCase.status === "MANUAL_REVIEW_REQUIRED";
  banner.dataset.tone = manual ? "warn" : "info";
  byId("banner-title").textContent = manual ? "Mandatory human review" : "Passenger clarification needed";
  byId("banner-reason").textContent = reviewCase.escalationReason;
}

/** @param {import("./types.js").PrivacySafeEvidenceSummary} evidence */
function renderEvidence(evidence) {
  byId("found-context").textContent = evidence.foundAt === null
    ? evidence.foundContext
    : `Found ${formatDate(evidence.foundAt)} · ${evidence.foundContext}`;
  byId("evidence-rows").replaceChildren(...evidence.comparisons.map(({ label, claim, found }) => {
    const row = document.createElement("tr");
    const heading = elementWithText("th", label);
    heading.scope = "row";
    row.append(heading, elementWithText("td", claim), elementWithText("td", found));
    return row;
  }));
  byId("redactions").hidden = evidence.redactedFields.length === 0;
  byId("redaction-list").replaceChildren(...evidence.redactedFields.map((label) => {
    const item = elementWithText("li", label);
    const badge = elementWithText("span", "[REDACTED — SENSITIVE]");
    badge.className = "review-badge";
    badge.dataset.tone = "warn";
    item.append(badge);
    return item;
  }));
}

/** @param {import("./types.js").MatchExplanation} explanation */
function renderExplanation(explanation) {
  const { score, summaryReason, attributeBreakdown, conflicts } = explanation;
  byId("match-score").textContent = score === null ? "Unscored" : `${Math.round(score * 100)}% match`;
  byId("match-summary").textContent = summaryReason;
  byId("match-attributes").replaceChildren(...attributeBreakdown.map(({ label, signal }) => {
    const row = document.createElement("div");
    const value = elementWithText("dd", signal);
    value.dataset.tone = signal === "Aligned" ? "ok" : signal === "Missing" ? "info" : "warn";
    row.append(elementWithText("dt", label), value);
    return row;
  }));
  byId("match-conflicts").replaceChildren(...conflicts.map((conflict) => elementWithText("li", conflict)));
}
