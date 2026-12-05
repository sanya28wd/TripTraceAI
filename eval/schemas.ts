import assert from "node:assert/strict";
import structuredSchemas from "../api/src/structured-schemas.js";

export const categories = [
  "clear_match", "clear_mismatch", "uncertain_claim", "sensitive_item", "conflicting_details",
] as const;

const routes = [
  "CANDIDATE_MATCHED", "NO_MATCH", "NEEDS_CLARIFICATION", "MANUAL_REVIEW_REQUIRED",
] as const;

export const attributes = [
  "category", "itemType", "colour", "brand", "tripId", "sizeHint", "seatAreaHint", "distinctiveMark",
] as const;

export type Category = typeof categories[number];
export type Route = typeof routes[number];
export type Attribute = typeof attributes[number];
export type Item = Readonly<Record<Exclude<Attribute, "tripId">, string | null> & {
  category: string;
  sensitive: boolean;
}>;
export type Pair = Readonly<{
  pair_id: string;
  category: Category;
  trip_id: string;
  claim: Item & { handoverRequested?: boolean };
  evidence: Item & { tripId: string };
  expected_route: Route;
  is_sensitive: boolean;
  has_conflict: boolean;
}>;
export type MatchResult = Readonly<{
  score: number;
  breakdown: Readonly<Record<Attribute, number>>;
  reason: string;
  predicted_route: Route;
}>;

const sharedFields = ["category", "colour", "sizeHint", "seatAreaHint", "sensitive"];
const fixtureFields = ["itemType", "brand", "distinctiveMark"];
const pairFields = [
  "pair_id", "category", "trip_id", "claim", "evidence", "expected_route", "is_sensitive", "has_conflict",
];

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function hasFields(value: Record<string, unknown>, fields: readonly string[]): boolean {
  return Object.keys(value).length === fields.length && fields.every((field) => Object.hasOwn(value, field));
}

function isToken(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(value);
}

function validateItem(value: unknown, extraFields: readonly string[], label: string): void {
  assert(isRecord(value) && hasFields(value, [...sharedFields, ...fixtureFields, ...extraFields]),
    `${label}: unexpected or missing item fields`);
  const shared = Object.fromEntries(sharedFields.map((field) => [field, value[field]]));
  const validation = structuredSchemas.validateStrict(sharedFields, shared);
  assert(validation.ok, `${label}: ${validation.ok ? "" : validation.reason}`);
  for (const field of fixtureFields) {
    assert(value[field] === null || isToken(value[field]), `${label}: invalid ${field}`);
  }
}

export function validatePair(value: unknown, label: string): asserts value is Pair {
  assert(isRecord(value) && hasFields(value, pairFields), `${label}: unexpected or missing pair fields`);
  assert(isToken(value.pair_id) && isToken(value.trip_id), `${label}: invalid pair or trip reference`);
  const context = `${label} (${value.pair_id})`;
  assert(categories.some((category) => category === value.category), `${context}: invalid category`);
  assert(routes.some((route) => route === value.expected_route), `${context}: invalid expected_route`);
  assert(typeof value.is_sensitive === "boolean" && typeof value.has_conflict === "boolean",
    `${context}: invalid annotation flags`);
  const claimExtras = isRecord(value.claim) && Object.hasOwn(value.claim, "handoverRequested")
    ? ["handoverRequested"] : [];
  validateItem(value.claim, claimExtras, `${context}.claim`);
  assert(isRecord(value.claim) && (claimExtras.length === 0 || typeof value.claim.handoverRequested === "boolean"),
    `${context}: invalid handoverRequested`);
  validateItem(value.evidence, ["tripId"], `${context}.evidence`);
  assert(isRecord(value.evidence) && isToken(value.evidence.tripId), `${context}: invalid evidence.tripId`);
}

export function validateResult(value: unknown, pairId: string): asserts value is MatchResult {
  assert(isRecord(value) && hasFields(value, ["score", "breakdown", "reason", "predicted_route"]),
    `${pairId}: unexpected or missing match result fields`);
  assert(typeof value.score === "number" && value.score >= 0 && value.score <= 1,
    `${pairId}: score must be in [0, 1]`);
  assert(typeof value.reason === "string" && value.reason.trim(), `${pairId}: missing reason`);
  assert(routes.some((route) => route === value.predicted_route), `${pairId}: invalid predicted_route`);
  const breakdown = value.breakdown;
  assert(isRecord(breakdown) && hasFields(breakdown, attributes), `${pairId}: invalid breakdown fields`);
  for (const attribute of attributes) {
    const contribution: unknown = breakdown[attribute];
    assert(typeof contribution === "number" && contribution >= 0 && contribution <= 1,
      `${pairId}: invalid breakdown for ${attribute}`);
  }
}
