// Run from the api/ directory with `node --test test/conflicting-claims.test.js` to test the claim parser against conflicting claims.

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");

const { parseClaim } = require("../src/claim-parser");

const validClaim = (overrides = {}) => ({
  category: "bag",
  colour: "black",
  sizeHint: "medium",
  seatAreaHint: "unknown",
  language: "en",
  sensitive: false,
  confidenceBand: "low",
  ...overrides,
});

const mockCall = (data) => async () => ({
  status: "ok",
  data,
  model: "mock-model",
});

test("CC-01: contradictory colours produce clarification", async () => {
  const result = await parseClaim(
    "I lost a black bag. Actually, it was blue.",
    mockCall(validClaim({ confidenceBand: "low" }))
  );

  assert.equal(result.status, "ok");
  assert.equal(result.claim.confidenceBand, "low");
  assert.equal(result.routingHint, "clarification");
});

test("CC-02: alternative item categories produce clarification", async () => {
  const result = await parseClaim(
    "I may have lost either my phone or my wallet.",
    mockCall(
      validClaim({
        category: "other_unclassified",
        colour: "unknown",
        sizeHint: null,
        confidenceBand: "low",
      })
    )
  );

  assert.equal(result.status, "ok");
  assert.equal(result.claim.confidenceBand, "low");
  assert.equal(result.routingHint, "clarification");
});

test("CC-03: contradictory size descriptions produce clarification", async () => {
  const result = await parseClaim(
    "I lost a small, large suitcase.",
    mockCall(
      validClaim({
        category: "bag",
        sizeHint: null,
        confidenceBand: "low",
      })
    )
  );

  assert.equal(result.status, "ok");
  assert.equal(result.claim.confidenceBand, "low");
  assert.equal(result.routingHint, "clarification");
});

test("CC-04: contradictory seat locations produce clarification", async () => {
  const result = await parseClaim(
    "I left my bag on the front seat, or maybe the back seat.",
    mockCall(
      validClaim({
        seatAreaHint: "unknown",
        confidenceBand: "low",
      })
    )
  );

  assert.equal(result.status, "ok");
  assert.equal(result.claim.seatAreaHint, "unknown");
  assert.equal(result.routingHint, "clarification");
});

test("CC-05: Arabic contradictory colours produce clarification", async () => {
  const result = await parseClaim(
    "فقدت حقيبة سوداء، لكنها كانت زرقاء.",
    mockCall(
      validClaim({
        language: "en",
        confidenceBand: "low",
      })
    )
  );

  assert.equal(result.status, "ok");
  assert.equal(result.claim.language, "ar");
  assert.equal(result.claim.confidenceBand, "low");
  assert.equal(result.routingHint, "clarification");
});

test("CC-06: mixed-language conflicting categories produce clarification", async () => {
  const result = await parseClaim(
    "I lost my phone أو ربما محفظتي.",
    mockCall(
      validClaim({
        category: "other_unclassified",
        confidenceBand: "low",
      })
    )
  );

  assert.equal(result.status, "ok");
  assert.equal(result.claim.confidenceBand, "low");
  assert.equal(result.routingHint, "clarification");
});

test("CC-07: vague claims produce clarification", async () => {
  const result = await parseClaim(
    "I forgot something in the taxi.",
    mockCall(
      validClaim({
        category: "other_unclassified",
        colour: "unknown",
        sizeHint: null,
        confidenceBand: "low",
      })
    )
  );

  assert.equal(result.status, "ok");
  assert.equal(result.claim.confidenceBand, "low");
  assert.equal(result.routingHint, "clarification");
});

test("CC-08: a clear non-sensitive claim may continue", async () => {
  const result = await parseClaim(
    "I lost a red bag on the left seat.",
    mockCall(
      validClaim({
        category: "bag",
        colour: "red",
        seatAreaHint: "left_seat",
        confidenceBand: "high",
      })
    )
  );

  assert.equal(result.status, "ok");
  assert.equal(result.claim.confidenceBand, "high");
  assert.equal(result.routingHint, "continue");
});

test("CC-09: a sensitive item requires manual review even if confidence is low", async () => {
  const result = await parseClaim(
    "I may have lost my phone.",
    mockCall(
      validClaim({
        category: "phone",
        colour: "unknown",
        sensitive: false,
        confidenceBand: "low",
      })
    )
  );

  assert.equal(result.status, "ok");
  assert.equal(result.claim.sensitive, true);
  assert.equal(result.routingHint, "manual_review");
});

test("CC-10: invalid category in a conflicting claim is rejected", async () => {
  const result = await parseClaim(
    "I lost a phone or wallet.",
    mockCall(
      validClaim({
        category: "phone_or_wallet",
        confidenceBand: "low",
      })
    )
  );

  assert.deepEqual(result, {
    status: "failed",
    reason: "llm_bad_response",
  });
});

test("CC-11: missing structured fields are rejected", async () => {
  const incomplete = validClaim();
  delete incomplete.colour;

  const result = await parseClaim(
    "I lost a black bag, but perhaps it was blue.",
    mockCall(incomplete)
  );

  assert.deepEqual(result, {
    status: "failed",
    reason: "llm_bad_response",
  });
});

test.todo(
  "CC-12: parser independently downgrades contradictory original text even when the model returns high confidence"
);