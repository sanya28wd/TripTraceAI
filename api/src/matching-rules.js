"use strict";

/** Pure scoring and rules: no database, no HTTP, no model calls. Same input, same decision. */

const { resolveSensitive } = require("./vocabulary");

const rulesVersion = "match-rules-2026-12-07.1";
const weights = Object.freeze({ category: 0.5, colour: 0.25, seatAreaHint: 0.15, sizeHint: 0.1 });
const weightedFields = Object.keys(weights).sort((left, right) => weights[right] - weights[left]);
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
  passenger_conflict: "The passenger gave different details for the same item.",
  missing_detail: "A required claim detail is missing.",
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
  sizeHint: { en: "About how big was the item?", ar: "ما الحجم التقريبي للغرض؟" },
  general: { en: "What detail would help identify the item?", ar: "ما التفصيل الذي قد يساعد في التعرّف على الغرض؟" },
});

const conflictQuestions = Object.freeze({
  category: { en: "You mentioned different types of items. Which one did you leave behind?", ar: "ذكرت أكثر من نوع من الأغراض. أيّ غرض تركته؟" },
  colour: { en: "You mentioned different colours. What was the item’s main colour?", ar: "ذكرت ألوانًا مختلفة. ما اللون الرئيسي للغرض؟" },
  seatAreaHint: { en: "You mentioned different places. Where exactly did you leave the item?", ar: "ذكرت أكثر من مكان. أين تركت الغرض بالتحديد؟" },
  sizeHint: { en: "You described the size in different ways. About how big was the item?", ar: "وصفت حجم الغرض بأكثر من طريقة. ما حجمه التقريبي؟" },
});

const missingField = (claim) => weightedFields.find((field) => isUnknown(field, claim[field]));

/** @typedef {{field: string, kind: "passenger_conflict"|"missing_detail"|"ambiguous_candidates"|"minor_conflict"|"unclear_claim"|"insufficient_detail"}} FollowUp */

/** @returns {FollowUp} */
const clarificationHook = (claim, result) => {
  if (Object.hasOwn(conflictQuestions, claim.conflictField)) return { kind: "passenger_conflict", field: claim.conflictField };
  const reason = result?.reason;
  if (reason === "minor_conflict") return { kind: reason, field: result.best.conflictingFields[0] };
  const missing = missingField(claim);
  if (missing) return { kind: "missing_detail", field: missing };
  if (reason === "ambiguous_candidates") return { kind: reason, field: result.clarificationsAsked === 0 ? "sizeHint" : "seatAreaHint" };
  if (reason === "unclear_claim") return { kind: reason, field: "category" };
  return { kind: "insufficient_detail", field: "general" };
};

const renderClarification = (hook, language) => {
  const lang = language === "ar" ? "ar" : "en";
  if (hook?.kind === "passenger_conflict" && Object.hasOwn(conflictQuestions, hook.field)) return conflictQuestions[hook.field][lang];
  if (hook?.kind === "ambiguous_candidates" && hook.field === "seatAreaHint") {
    return lang === "ar" ? "أين تركت الغرض بالتحديد داخل المركبة؟" : "Where exactly in the vehicle did you leave the item?";
  }
  return (Object.hasOwn(questions, hook?.field) ? questions[hook.field] : questions.general)[lang];
};

const clarificationQuestion = (claim, result, language) => renderClarification(clarificationHook(claim, result), language);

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
  if (Object.hasOwn(conflictQuestions, claim.conflictField)) return clarify("passenger_conflict");
  if (claim.confidenceBand === "low" || claim.category === "other_unclassified") return clarify("unclear_claim");
  if (missingField(claim)) return clarify("missing_detail");
  if (best === null) return manual("claim_without_detection");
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

module.exports = { clarificationHook, clarificationQuestion, decide, explain, renderClarification, rulesVersion, scoreMatch, thresholds, weights };
