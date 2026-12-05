import assert from "node:assert/strict";
import vocabulary from "../api/src/vocabulary.js";
import { attributes, type Attribute, type MatchResult, type Pair, type Route } from "./schemas.ts";

export type Thresholds = Readonly<{ low: number; high: number }>;
export type MatchInput = Pick<Pair, "trip_id" | "claim" | "evidence">;
type Comparison = Readonly<{ claim: string | null; evidence: string | null }>;

const weights: Readonly<Record<Attribute, number>> = {
  category: 25, itemType: 15, colour: 20, brand: 20, tripId: 10, sizeHint: 5, seatAreaHint: 5, distinctiveMark: 0,
};

function known(value: string | null): string | null {
  return value === "unknown" || value === "other_unclassified" ? null : value;
}

export function comparisonFor(input: MatchInput, attribute: Attribute): Comparison {
  if (attribute === "tripId") return { claim: input.trip_id, evidence: input.evidence.tripId };
  return { claim: known(input.claim[attribute]), evidence: known(input.evidence[attribute]) };
}

function agrees({ claim, evidence }: Comparison): boolean {
  return claim !== null && claim === evidence;
}

function differs({ claim, evidence }: Comparison): boolean {
  return claim !== null && evidence !== null && claim !== evidence;
}

function predictedRoute(input: MatchInput, score: number, thresholds: Thresholds): Route {
  const { claim, evidence } = input;
  if (vocabulary.resolveSensitive(claim) || vocabulary.resolveSensitive(evidence)
    || claim.category === "keys" || evidence.category === "keys" || claim.handoverRequested === true) {
    return "MANUAL_REVIEW_REQUIRED";
  }
  const incompatible: readonly Attribute[] = ["tripId", "category", "itemType"];
  if (incompatible.some((field) => differs(comparisonFor(input, field)))) return "NO_MATCH";
  const criticalDetails: readonly Attribute[] = ["colour", "brand", "distinctiveMark"];
  if (criticalDetails.some((field) => differs(comparisonFor(input, field)))) return "MANUAL_REVIEW_REQUIRED";
  if (score < thresholds.low) return "NO_MATCH";
  const corroboratedType = agrees(comparisonFor(input, "itemType")) && agrees(comparisonFor(input, "category"));
  if (score >= thresholds.high && corroboratedType) return "CANDIDATE_MATCHED";
  return "NEEDS_CLARIFICATION";
}

export function matchPair(input: MatchInput, thresholds: Thresholds): MatchResult {
  assert(0 <= thresholds.low && thresholds.low < thresholds.high && thresholds.high <= 1,
    "Expected thresholds with 0 <= low < high <= 1");
  const comparisons = attributes.map((attribute) => {
    const values = comparisonFor(input, attribute);
    const relation = agrees(values) ? "agree" : differs(values) ? "differ" : "missing";
    return {
      attribute,
      points: relation === "agree" ? weights[attribute] : 0,
      clause: `${attribute}: claim=${JSON.stringify(values.claim)}, evidence=${JSON.stringify(values.evidence)} (${relation})`,
    };
  });
  const score = comparisons.reduce((total, { points }) => total + points, 0) / 100;
  const breakdown = Object.fromEntries(
    comparisons.map(({ attribute, points }) => [attribute, points / 100]),
  ) as Record<Attribute, number>;
  const flags = [
    input.claim.sensitive ? "claim.sensitive=true" : null,
    input.evidence.sensitive ? "evidence.sensitive=true" : null,
    input.claim.handoverRequested ? "claim.handoverRequested=true" : null,
  ];
  return {
    score,
    breakdown,
    reason: [...comparisons.map(({ clause }) => clause), ...flags.filter((flag) => flag !== null)].join("; "),
    predicted_route: predictedRoute(input, score, thresholds),
  };
}
