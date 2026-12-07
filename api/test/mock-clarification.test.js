// Run from api/: node --test test/mock-clarification.test.js
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");

const { openDatabase } = require("../src/db");
const { createRequestHandler } = require("../src/server");

test("mock: a clarification reply moves TRIP-1002 to review once", async (t) => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mock-reply-"));
  const db = openDatabase(dataDir);
  const server = http.createServer(createRequestHandler({ db, dataDir }));
  await new Promise((resolve) => server.listen(0, resolve));
  t.after(() => { server.close(); db.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

  const reply = (tripId, body) => fetch(`http://127.0.0.1:${server.address().port}/v1/mock/cases/${tripId}/clarification`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });

  assert.equal((await reply("TRIP-1002", { reply: "   " })).status, 400);
  assert.equal((await reply("TRIP-1002", { reply: "x".repeat(501) })).status, 400);
  assert.equal((await reply("TRIP-9999", { reply: "black" })).status, 404);

  const answered = await reply("TRIP-1002", { reply: "Black leather, palm-sized" });
  assert.equal(answered.status, 200);
  const view = await answered.json();
  assert.equal(view.status, "manual_review");
  assert.notEqual(view.responseType, "clarification");
  assert.equal(view.clarificationQuestion, null);
  assert.deepEqual(view.history.map((event) => event.eventType).slice(-2), ["clarification_submitted", "manual_review_requested"]);

  assert.equal((await reply("TRIP-1002", { reply: "again" })).status, 409);
  assert.equal((await reply("TRIP-1001", { reply: "black" })).status, 409);
});
