import assert from "node:assert/strict";
import { predict, readPairs } from "./evaluation.ts";
import type { Category, Route } from "./schemas.ts";
import { checkpointThresholds } from "./thresholds.ts";

const pairs = readPairs(new URL("./demo_cases.json", import.meta.url));
const { low, high } = checkpointThresholds;
const cases: ReadonlyArray<{ category: Category; route: Route; min: number; maxExclusive: number }> = [
  { category: "clear_match", route: "CANDIDATE_MATCHED", min: high, maxExclusive: Infinity },
  { category: "uncertain_claim", route: "NEEDS_CLARIFICATION", min: low, maxExclusive: high },
  { category: "sensitive_item", route: "MANUAL_REVIEW_REQUIRED", min: high, maxExclusive: Infinity },
];

assert.equal(pairs.length, cases.length, "Expected exactly three checkpoint demo cases");
for (const { category, route, min, maxExclusive } of cases) {
  const pair = pairs.find((candidate) => candidate.category === category);
  assert(pair, `Missing demo case for ${category}`);
  assert.equal(pair.expected_route, route, `${pair.pair_id}: incorrect fixture route`);
  const { score, predicted_route } = predict(pair, checkpointThresholds).result;
  assert.equal(predicted_route, route, `${pair.pair_id}: incorrect predicted route`);
  assert(score >= min && score < maxExclusive, `${pair.pair_id}: unexpected score ${score}`);
  console.log(`${pair.pair_id}: ${score.toFixed(2)} ${predicted_route} (grounded explanation)`);
}
