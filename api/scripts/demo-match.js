"use strict";
const fs = require("node:fs");
const base = process.env.BASE ?? "http://localhost:8000";
const [imagePath, claimText] = process.argv.slice(2);

const post = async (url, body, type = "application/json") => {
  const response = await fetch(base + url, {
    method: "POST",
    headers: { "Content-Type": type },
    body: type === "application/json" ? JSON.stringify(body) : body,
  });
  const data = await response.json();
  if (!response.ok) throw new Error(`${url} ${response.status} ${JSON.stringify(data)}`);
  return data;
};

(async () => {
  const { tripId } = await post("/v1/trips", {});
  const item = await post("/v1/cases", { tripId, sourceType: "detection" });
  const type = imagePath.toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
  const image = await post(`/v1/cases/${item.caseId}/images`, fs.readFileSync(imagePath), type);
  console.log((await post(`/v1/cases/${item.caseId}/describe`, { imageId: image.imageId })).evidence);
  const claim = await post("/v1/cases", { tripId, sourceType: "passenger_claim" });
  console.log((await post(`/v1/cases/${claim.caseId}/parse-claim`, { description: claimText })).claim);
  const result = await post(`/v1/cases/${claim.caseId}/match`, {});
  console.log(result.action, result.reason, result.score, result.explanation);
})().catch((error) => { console.error(error.message); process.exitCode = 1; });