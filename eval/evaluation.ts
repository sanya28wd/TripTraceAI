import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { comparisonFor, matchPair, type Thresholds } from "./reference_matcher.ts";
import { attributes, validatePair, validateResult, type Attribute, type MatchResult, type Pair } from "./schemas.ts";

type Prediction = Readonly<{ pair: Pair; result: MatchResult }>;
type Rate = Readonly<{ count: number; total: number }>;

export function readPairs(url: URL): readonly Pair[] {
  const rows: unknown = JSON.parse(readFileSync(url, "utf8"));
  assert(Array.isArray(rows) && rows.length > 0, `${url.pathname}: expected a nonempty array`);
  const pairs = rows.map((row: unknown, index: number) => {
    validatePair(row, `${url.pathname} row ${index + 1}`);
    return row;
  });
  assert.equal(new Set(pairs.map(({ pair_id }) => pair_id)).size, pairs.length, "Duplicate pair ID");
  return pairs;
}

const comparisonClause = /^([A-Za-z]+): claim=(null|"[A-Za-z0-9_-]+"), evidence=(null|"[A-Za-z0-9_-]+") \((agree|differ|missing)\)$/;

export function checkGrounding(pair: Pair, reason: string): void {
  const seen = new Set<Attribute>();
  const trueFlags = new Set([
    ...(pair.claim.sensitive ? ["claim.sensitive=true"] : []),
    ...(pair.evidence.sensitive ? ["evidence.sensitive=true"] : []),
    ...(pair.claim.handoverRequested ? ["claim.handoverRequested=true"] : []),
  ]);
  for (const clause of reason.split("; ")) {
    if (trueFlags.delete(clause)) continue;
    const match = comparisonClause.exec(clause);
    assert(match, `${pair.pair_id}: unsupported explanation clause ${clause}`);
    const [, field, claimText, evidenceText, relation] = match;
    const attribute = attributes.find((candidate) => candidate === field);
    assert(attribute && !seen.has(attribute), `${pair.pair_id}: unknown or repeated explanation field ${field}`);
    seen.add(attribute);
    const sources = comparisonFor(pair, attribute);
    const claimed: unknown = JSON.parse(claimText);
    const observed: unknown = JSON.parse(evidenceText);
    const context = `${pair.pair_id}: ${attribute}`;
    assert.equal(claimed, sources.claim, `${context} claim value is ungrounded`);
    assert.equal(observed, sources.evidence, `${context} evidence value is ungrounded`);
    const hasBoth = claimed !== null && observed !== null;
    assert.equal(relation, hasBoth ? (claimed === observed ? "agree" : "differ") : "missing",
      `${context} relationship is ungrounded`);
  }
  assert.equal(seen.size, attributes.length, `${pair.pair_id}: incomplete comparisons`);
  assert.equal(trueFlags.size, 0, `${pair.pair_id}: missing source flags`);
}

export function predict(pair: Pair, thresholds: Thresholds): Prediction {
  const { claim, evidence, trip_id } = pair;
  const result = matchPair({ claim, evidence, trip_id }, thresholds);
  validateResult(result, pair.pair_id);
  checkGrounding(pair, result.reason);
  return { pair, result };
}

export function measure(predictions: readonly Prediction[]) {
  const automatic = ({ result }: Prediction): boolean => result.predicted_route === "CANDIDATE_MATCHED";
  const review = predictions.filter(({ pair }) => pair.is_sensitive || pair.has_conflict);
  const negatives = predictions.filter(({ pair }) =>
    pair.category === "clear_mismatch" || pair.is_sensitive || pair.has_conflict);
  const positives = predictions.filter(({ pair }) => pair.category === "clear_match");
  return {
    falseMatches: rate(negatives.filter(automatic).length, negatives.length),
    missedMatches: rate(positives.filter((prediction) => !automatic(prediction)).length, positives.length),
    escalation: rate(review.filter(({ result }) =>
      result.predicted_route === "MANUAL_REVIEW_REQUIRED" || result.predicted_route === "NEEDS_CLARIFICATION",
    ).length, review.length),
    routeAccuracy: rate(predictions.filter(({ pair, result }) => pair.expected_route === result.predicted_route).length,
      predictions.length),
  };
}

function rate(count: number, total: number): Rate {
  assert(total > 0, "Cannot measure a rate with no qualifying fixtures");
  return { count, total };
}

export function formatRate({ count, total }: Rate): string {
  return `${(100 * count / total).toFixed(1)}% (${count}/${total})`;
}
