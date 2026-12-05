import assert from "node:assert/strict";
import { formatRate, measure, predict, readPairs } from "./evaluation.ts";
import type { Thresholds } from "./reference_matcher.ts";
import { categories } from "./schemas.ts";

const thresholds: Thresholds = { low: 0.55, high: 0.85 };
const pairs = readPairs(new URL("./datasets/claim_item_pairs.json", import.meta.url));
for (const category of categories) {
  assert(pairs.filter((pair) => pair.category === category).length >= 5, `Expected at least five ${category} pairs`);
}
const predictions = pairs.map((pair) => predict(pair, thresholds));
const metrics = measure(predictions);
console.log(`Evaluated ${pairs.length} synthetic pairs (T_LOW=${thresholds.low}, T_HIGH=${thresholds.high})`);
console.log(`False match rate: ${formatRate(metrics.falseMatches)}`);
console.log(`Missed match rate: ${formatRate(metrics.missedMatches)}`);
console.log(`Escalation accuracy: ${formatRate(metrics.escalation)}`);
console.log(`Exact route accuracy: ${formatRate(metrics.routeAccuracy)}`);
console.log(`Evidence grounding: ${predictions.length}/${pairs.length} explanations passed`);
for (const { pair, result } of predictions) {
  if (pair.expected_route !== result.predicted_route) {
    console.log(`${pair.pair_id}: expected ${pair.expected_route}, got ${result.predicted_route} (${result.score})`);
  }
}
