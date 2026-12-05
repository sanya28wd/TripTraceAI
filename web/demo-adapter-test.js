"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { openDatabase } = require("../api/src/db");
const { createRequestHandler } = require("../api/src/server");

const source = fs.readFileSync(path.join(__dirname, "js", "demo-api.js"), "utf8");
const fixtures = fs.readFileSync(path.join(__dirname, "demo", "mock-cases.json"), "utf8");

/** @param {number} initialStatus */
const createBrowserAdapter = (initialStatus) => {
  const storage = new Map([["triptrace.demo.v1", '{"cases":[],"alerts":[]}']]);
  const window = {
    location: new URL("https://example.invalid/passenger/?reset-demo"),
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    fetch: async (url) => url === "/demo/mock-cases.json"
      ? new Response(fixtures, { headers: { "Content-Type": "application/json" } })
      : new Response(null, { status: initialStatus }),
  };
  vm.runInNewContext(source, { window, document: { readyState: "complete" }, URL, URLSearchParams, FormData, File, Response, crypto });
  return window.fetch;
};

const claimPath = "/v1/mock/claims";
const detailPath = "/v1/mock/cases/TRIP-1001";
const driverPath = "/v1/mock/driver/alerts";

const checkAdapter = async (fetchAdapter) => {
  const form = new FormData();
  form.set("tripId", "TRIP-1001");
  form.set("description", "Synthetic black bag");
  const sendClaim = () => fetchAdapter(claimPath, { method: "POST", body: form });

  let response = await sendClaim();
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "invalid_claim");
  form.set("language", "en");
  form.set("itemImage", new File(["ordinary plain text fixture"], "synthetic.png", { type: "image/png" }));
  form.set("imageConsent", "true");
  response = await sendClaim();
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "invalid_image");

  form.delete("itemImage");
  response = await sendClaim();
  assert.equal(response.status, 200);
  const passenger = await response.json();
  assert.equal(passenger.status, "driver_alerted");
  assert(!("detectedItem" in passenger));
  assert.equal((await (await fetchAdapter(detailPath)).json()).status, "driver_alerted");

  const { alerts } = await (await fetchAdapter(driverPath)).json();
  assert.equal(alerts.length, 1);
  const alertPath = `${driverPath}/${alerts[0].alertId}`;
  const read = await fetchAdapter(`${alertPath}/read`, { method: "POST" });
  assert.equal(read.status, 200);
  assert.equal((await read.json()).alertStatus, "in_progress");
  const action = await fetchAdapter(`${alertPath}/actions`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "secure" }),
  });
  assert.equal(action.status, 200);
  assert.equal((await action.json()).caseStatus, "secured");
  assert.equal((await (await fetchAdapter(detailPath)).json()).status, "secured");
};

const main = async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "triptrace-demo-adapters-"));
  const db = openDatabase(dataDir);
  const server = http.createServer(createRequestHandler({ db, dataDir }));
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const { port } = server.address();
    await checkAdapter((url, options) => fetch(`http://127.0.0.1:${port}${url}`, options));
    await checkAdapter(createBrowserAdapter(404));
    const outage = createBrowserAdapter(503);
    assert.equal((await outage(detailPath)).status, 503, "A gateway outage must not switch to the local demo");
    console.log("TripTrace demo adapter parity passed.");
  } finally {
    await new Promise((resolve) => server.close(resolve));
    db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
};

main().catch((error) => { console.error(error); process.exitCode = 1; });
