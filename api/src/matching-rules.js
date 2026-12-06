"use strict";

/** Pure scoring and rules: no database, no HTTP, no model calls. Same input, same decision. */

const { resolveSensitive } = require("./vocabulary");

const rulesVersion = "match-rules-2026-12-05.1";
const weights = Object.freeze({ category: 0.5, colour: 0.25, seatAreaHint: 0.15, sizeHint: 0.1 });
const thresholds = Object.freeze({ alertDriver: 0.75, plausible: 0.5, ambiguityMargin: 0.1, maxClarifications: 2 });

const isUnknown = (field, value) => value === null || value === undefined || value === "unknown"
  || (field === "category" && value === "other_unclassified");

const sizeOrder = ["small", "medium", "large"];
const isNextSize = (a, b) => Math.abs(sizeOrder.indexOf(a) - sizeOrder.indexOf(b)) === 1;

/** A field is "match", "conflict" or "unknown". Unknown earns nothing but is not a conflict. */
const scoreMatch = (claim, evidence) => {
  const breakdown = Object.entries(weights).map(([field, weight]) => {
    const claimValue = claim[field] ?? null;
    const evidenceValue = evidence[field] ?? null;
    const result = isUnknown(field, claimValue) || isUnknown(field, evidenceValue) ? "unknown"
      : claimValue === evidenceValue ? "match"
        : field === "sizeHint" && isNextSize(claimValue, evidenceValue) ? "unknown" : "conflict";
    return { field, claimValue, evidenceValue, result, weight, points: result === "match" ? weight : 0 };
  });
  const fieldsWith = (result) => breakdown.filter((row) => row.result === result).map((row) => row.field);
  return {
    score: Math.round(breakdown.reduce((total, row) => total + row.points, 0) * 100) / 100,
    breakdown,
    matchingFields: fieldsWith("match"),
    conflictingFields: fieldsWith("conflict"),
    unknownFields: fieldsWith("unknown"),
  };
};

const fieldLabels = Object.freeze({ category: "item type", colour: "colour", seatAreaHint: "seat area", sizeHint: "size" });
const labelList = (fields) => (fields.length === 0 ? "none" : fields.map((field) => fieldLabels[field]).join(", "));

const reasonText = Object.freeze({
  privacy_blocked: "An image for this trip failed the privacy check.",
  claim_without_detection: "No usable detected item exists for this trip.",
  sensitive_item: "The claim or the detected item is sensitive, so a person must decide.",
  unclear_claim: "The claim does not clearly describe one item.",
  low_evidence_confidence: "The item description from the image has low confidence.",
  conflicting_details: "The claim disagrees with the detected item on item type or colour.",
  minor_conflict: "Seat area or size differs, so more detail is needed.",
  ambiguous_candidates: "More than one detected item fits the claim about equally well.",
  competing_claims: "Another claim on this trip points to the same item.",
  evidence_under_review: "The detected item is already under operations review.",
  insufficient_detail: "Nothing conflicts, but too few details agree.",
  clarification_limit: "The maximum number of clarification questions was reached.",
  strong_match: "Enough details agree and no safety rule applies. This does not confirm ownership.",
});

/** @param {{score: number, matchingFields: string[], conflictingFields: string[], unknownFields: string[]}|null} result @param {string} reason */
const explain = (result, reason) => (result === null ? reasonText[reason]
  : `${reasonText[reason]} Score ${result.score.toFixed(2)}. Agrees: ${labelList(result.matchingFields)}. Conflicts: ${labelList(result.conflictingFields)}. Unknown: ${labelList(result.unknownFields)}.`);

// Questions are fixed templates and never contain evidence values, so a passenger cannot learn what was found.
const questions = Object.freeze({
  category: { en: "What kind of item did you lose?", ar: "ما نوع الغرض الذي فقدته؟" },
  colour: { en: "What is the main colour of the item?", ar: "ما اللون الرئيسي للغرض؟" },
  seatAreaHint: { en: "Where in the vehicle did you leave it?", ar: "أين تركته داخل السيارة؟" },
  sizeHint: { en: "Is the item small, medium or large?", ar: "هل الغرض صغير أم متوسط أم كبير؟" },
  general: { en: "Can you describe the item in more detail?", ar: "هل يمكنك وصف الغرض بتفصيل أكثر؟" },
});

const clarificationQuestion = (claim, result, language) => {
  const field = Object.keys(weights).find((name) => isUnknown(name, claim[name]))
    ?? result?.conflictingFields[0] ?? "general";
  return questions[field][language === "ar" ? "ar" : "en"];
};

/**
 * Chooses one action. Rules run top to bottom and the first that applies wins.
 * @param {{claim: object, candidates: Array<{evidenceCaseId: string, evidence: object, status: string, competing: boolean}>,
 *   privacyBlocked: boolean, clarificationsAsked: number}} input
 * @returns {{action: "alert_driver"|"ask_clarification"|"manual_review", reason: string, best: object|null, ranked: object[]}}
 */
const decide = ({ claim, candidates, privacyBlocked, clarificationsAsked }) => {
  const ranked = candidates
    .filter((candidate) => candidate.evidence.noItem !== true)
    .map((candidate) => ({ ...candidate, ...scoreMatch(claim, candidate.evidence) }))
    .sort((left, right) => right.score - left.score || left.evidenceCaseId.localeCompare(right.evidenceCaseId));
  const best = ranked[0] ?? null;
  const manual = (reason) => ({ action: "manual_review", reason, best, ranked });
  const clarify = (reason) => (clarificationsAsked >= thresholds.maxClarifications
    ? manual("clarification_limit") : { action: "ask_clarification", reason, best, ranked });

  if (privacyBlocked) return manual("privacy_blocked");
  if (resolveSensitive(claim) || (best !== null && resolveSensitive(best.evidence))) return manual("sensitive_item");
  if (best === null) return manual("claim_without_detection");
  if (claim.confidenceBand === "low" || claim.category === "other_unclassified") return clarify("unclear_claim");
  if (best.conflictingFields.some((field) => field === "category" || field === "colour")) return manual("conflicting_details");
  if (best.status === "manual_review") return manual("evidence_under_review");
  if (best.competing) return manual("competing_claims");
  if (best.evidence.confidenceBand === "low") return manual("low_evidence_confidence");
  const rival = ranked[1];
  if (rival && rival.score >= thresholds.plausible && best.score - rival.score <= thresholds.ambiguityMargin + 1e-9) return clarify("ambiguous_candidates");
  if (best.conflictingFields.length > 0) return clarify("minor_conflict");
  if (best.score < thresholds.alertDriver) return clarify("insufficient_detail");
  return { action: "alert_driver", reason: "strong_match", best, ranked };
};

module.exports = { clarificationQuestion, decide, explain, rulesVersion, scoreMatch, thresholds, weights };
