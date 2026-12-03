"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createRateLimiter } = require("../src/rate-limiter");

test("allows requests up to the configured limit", () => {
  const limiter = createRateLimiter({ limit: 2, windowMs: 1000 });
  assert.equal(limiter.check("client-1").allowed, true);
  assert.equal(limiter.check("client-1").allowed, true);
  assert.equal(limiter.check("client-1").allowed, false);
});

test("resets the limit after the window expires", () => {
  let currentTime = 0;
  const limiter = createRateLimiter({ limit: 1, windowMs: 1000, now: () => currentTime });

  assert.equal(limiter.check("client-1").allowed, true);
  assert.equal(limiter.check("client-1").allowed, false);

  currentTime = 1000;
  assert.equal(limiter.check("client-1").allowed, true);
});

test("tracks clients independently", () => {
  const limiter = createRateLimiter({ limit: 1 });
  assert.equal(limiter.check("client-1").allowed, true);
  assert.equal(limiter.check("client-1").allowed, false);
  assert.equal(limiter.check("client-2").allowed, true);
});

test("returns the remaining time when a client is rate-limited", () => {
  let currentTime = 100;
  const limiter = createRateLimiter({ limit: 1, windowMs: 1000, now: () => currentTime });

  limiter.check("client-1");
  currentTime = 400;

  const result = limiter.check("client-1");
  assert.equal(result.allowed, false);
  assert.equal(result.retryAfterMs, 700);
});

test("supports resetting an individual client and clearing all clients", () => {
  const limiter = createRateLimiter({ limit: 1 });

  limiter.check("client-1");
  limiter.reset("client-1");
  assert.equal(limiter.check("client-1").allowed, true);

  limiter.clear();
  assert.equal(limiter.check("client-1").allowed, true);
});