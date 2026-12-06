"use strict";

/** HTTP layer for Phase 7. Returns false when the path is not one of these routes. */

const service = require("./matching-service");
const { WorkflowError } = service;

const maxBodyBytes = 4 * 1024;

const sendJson = (response, statusCode, payload) => {
  response.writeHead(statusCode, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  response.end(JSON.stringify(payload));
};

const readBody = async (request) => {
  if ((request.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new WorkflowError(415, "unsupported_content_type", "Request must use application/json.");
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of request) {
    total += chunk.length;
    if (total <= maxBodyBytes) chunks.push(chunk);
  }
  if (total > maxBodyBytes) throw new WorkflowError(413, "request_too_large", "Request body is too large.");
  let body;
  try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new WorkflowError(400, "invalid_json", "Request body must be valid JSON."); }
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new WorkflowError(400, "invalid_json", "Request body must be a JSON object.");
  return body;
};

const parseOverride = (body) => {
  const allowed = ["decision", "reason", "actorId", "evidenceCaseId"];
  const reason = typeof body.reason === "string" ? body.reason.trim() : "";
  const valid = Object.keys(body).every((key) => allowed.includes(key))
    && service.overrideDecisions.includes(body.decision)
    && reason.length >= 10 && reason.length <= 500
    && typeof body.actorId === "string" && /^[A-Za-z0-9_-]{3,64}$/.test(body.actorId)
    && (body.evidenceCaseId === undefined || (typeof body.evidenceCaseId === "string" && body.evidenceCaseId.length <= 128));
  if (!valid) {
    throw new WorkflowError(400, "invalid_override", `Required: decision (${service.overrideDecisions.join(", ")}), reason (10-500 characters) and actorId.`);
  }
  return { decision: body.decision, reason, actorId: body.actorId, evidenceCaseId: body.evidenceCaseId };
};

const createMatchingRoutes = ({ db }) => {
  const routes = [
    ["POST", /^\/v1\/cases\/([^/]+)\/passenger-match$/, (request, id) => service.passengerResult(service.runMatch(db, id))],
    ["POST", /^\/v1\/cases\/([^/]+)\/match$/, (request, id) => {
      const result = service.runMatch(db, id);
      return { ...result, passenger: service.passengerResult(result) };
    }],
    ["GET", /^\/v1\/cases\/([^/]+)\/match$/, (request, id) => service.getMatch(db, id)],
    ["POST", /^\/v1\/cases\/([^/]+)\/override$/, async (request, id) => service.applyOverride(db, id, parseOverride(await readBody(request)))],
    ["GET", /^\/v1\/reviews$/, () => ({ reviews: service.listReviews(db) })],
  ];

  return async (request, response, requestUrl) => {
    for (const [method, pattern, handle] of routes) {
      const match = request.method === method && requestUrl.pathname.match(pattern);
      if (!match) continue;
      try {
        let id;
        try { id = match[1] === undefined ? undefined : decodeURIComponent(match[1]); } catch { throw new WorkflowError(400, "invalid_id", "The ID in the path is not valid."); }
        sendJson(response, 200, await handle(request, id));
      } catch (error) {
        if (!(error instanceof WorkflowError)) throw error;
        sendJson(response, error.statusCode, { error: error.code, message: error.message });
      }
      return true;
    }
    return false;
  };
};

module.exports = { createMatchingRoutes };
