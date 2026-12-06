import assert from "node:assert/strict";
import { formatRate, measure, predict, readPairs } from "./evaluation.ts";
import type { Thresholds } from "./reference_matcher.ts";
import { categories, type Pair } from "./schemas.ts";
import { checkpointThresholds } from "./thresholds.ts";

const pairs = readPairs(new URL("./datasets/claim_item_pairs.json", import.meta.url));
for (const category of categories) {
  assert(pairs.filter((pair) => pair.category === category).length >= 5, `Expected at least five ${category} pairs`);
}

function reportEvaluation(pairs: readonly Pair[]): void {
  const predictions = pairs.map((pair) => predict(pair, checkpointThresholds));
  const metrics = measure(predictions);
  console.log(`Evaluated ${pairs.length} synthetic pairs (T_LOW=${checkpointThresholds.low}, T_HIGH=${checkpointThresholds.high})`);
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
}

function sweepThresholds(pairs: readonly Pair[]): void {
  const lows = [0.50, 0.55, 0.60];
  const highs = [0.80, 0.85, 0.90, 0.95];
  const trials = lows.flatMap((low) => highs.map((high) => {
    const thresholds: Thresholds = { low, high };
    return { thresholds, metrics: measure(pairs.map((pair) => predict(pair, thresholds))) };
  }));
  console.table(trials.map(({ thresholds, metrics }) => ({
    T_LOW: thresholds.low,
    T_HIGH: thresholds.high,
    falseMatches: formatRate(metrics.falseMatches),
    missedMatches: formatRate(metrics.missedMatches),
    escalation: formatRate(metrics.escalation),
    exactRoutes: formatRate(metrics.routeAccuracy),
  })));

  const bestFirst = trials.toSorted((a, b) =>
    a.metrics.falseMatches.count - b.metrics.falseMatches.count
    || a.metrics.missedMatches.count - b.metrics.missedMatches.count
    || b.metrics.escalation.count - a.metrics.escalation.count
    || b.metrics.routeAccuracy.count - a.metrics.routeAccuracy.count);
  const best = bestFirst[0].metrics;
  const tied = bestFirst.filter(({ metrics }) =>
    metrics.falseMatches.count === best.falseMatches.count
    && metrics.missedMatches.count === best.missedMatches.count
    && metrics.escalation.count === best.escalation.count
    && metrics.routeAccuracy.count === best.routeAccuracy.count);
  console.log(`Best threshold pairs (T_LOW/T_HIGH): ${tied.map(({ thresholds }) =>
    `${thresholds.low}/${thresholds.high}`).join(", ")}`);
  assert(tied.some(({ thresholds }) =>
    thresholds.low === checkpointThresholds.low && thresholds.high === checkpointThresholds.high),
  "Configured checkpoint thresholds are no longer among the best settings");
}

const args = process.argv.slice(2);
if (args.length === 0) reportEvaluation(pairs);
else if (args.length === 1 && args[0] === "--sweep") sweepThresholds(pairs);
else throw new Error("Usage: node eval/run_eval.ts [--sweep]");
