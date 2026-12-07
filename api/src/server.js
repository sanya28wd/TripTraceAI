"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { openDatabase } = require("./db");
const { createTrip, getTrip, listSampleTripIds } = require("./trips-repo");
const { caseSourceTypes, createCase, getCase, getCaseTimeline, isCaseSourceType, listAuditEvents, TripNotFoundError } = require("./cases-repo");
const { bytesMatchContentType, CaseNotFoundError, getServableCrop, isImageContentType, listCaseImages, maxImageBytes, PrivacyBlockedError, readServableImage, saveCaseImage } = require("./images-repo");
const { readObject } = require("./object-store");
const { listEvidenceResults } = require("./evidence-results");
const { describeEvidence } = require("./evidence-describer");
const { maxClaimChars, parseClaim } = require("./claim-parser");
const { createCaseModels } = require("./case-models");
const { createRateLimiter } = require("./rate-limiter");
const { driverActions, driverTransitions, outcomeMessages } = require("./driver-actions");
const { createDriverInbox } = require("./driver-alerts-repo");
const { getCaseEvidence, listEvidence } = require("./evidence-repo");
const { createMatchingRoutes } = require("./matching-routes");
const { recheckClaims } = require("./matching-service");

const { createModelDetection, DetectorUnavailableError, simulateDetection, UnsupportedFixtureError } = require("./detection-provider");
const { DetectionConflictError, saveDetectionUpload } = require("./detection-upload");
const { detectItems } = require("./detector-client");
const { ChatError, createOwnershipChat } = require("./ownership-chat");
const { createRideDemo, isRideClaim, maxDescriptionChars, RideNotFoundError, ridePhases, RideStepError } = require("./ride-demo");

const { InvalidBodyError, PayloadTooLargeError, readBinaryBody, readJsonBody, readMultipartBody } = require("./request-body");
const { seedSampleCases } = require("../scripts/seed-sample-cases");

const port = Number(process.env.PORT ?? 8000);
const host = process.env.HOST ?? "127.0.0.1";
// Detection on detection-case uploads: the trained detector (TRIPTRACE_MODEL_DETECTION=1) or the
// two-fixture simulation (TRIPTRACE_SIMULATED_DETECTION=1). The model wins if both are set.
const modelUploads = process.env.TRIPTRACE_MODEL_DETECTION === "1";
const simulateUploads = modelUploads || process.env.TRIPTRACE_SIMULATED_DETECTION === "1";
const detectionProvider = modelUploads ? createModelDetection() : simulateDetection;
const seedSamplesOnStartup = process.env.SEED_SAMPLE_CASES === "1";
const persistentInbox = simulateUploads || seedSamplesOnStartup || process.env.TRIPTRACE_PERSISTENT_INBOX === "1";
const maxReplyChars = 500;
const mockCasesPath = path.join(__dirname, "..", "mock-data", "cases.json");
const dataDir = process.env.DATA_DIR ?? path.join(__dirname, "..", "storage");

/** @typedef {"detected" | "claim_submitted" | "clarification_needed" | "matched" | "driver_alerted" | "secured" | "manual_review" | "closed"} CaseStatus */
/** @typedef {import("./driver-actions").DriverAction} DriverAction */
/** @typedef {"new" | "in_progress" | "completed"} AlertStatus */
/** @typedef {{imageUrl: string, imageAlt: string, privacyStatus: "passed" | "failed" | "pending", crop: {width: number, height: number}}} SafeItemImage */
/** @typedef {{category: string, colour: string, seatAreaHint: string, confidence: number|null, boundingBox: object|null, noItem: boolean, modelVersion: string|null, image?: SafeItemImage}} DetectedItem */
/**
 * @typedef {object} MockCase
 * @property {string} tripId
 * @property {string} caseId
 * @property {CaseStatus} status
 * @property {"en" | "ar"} language
 * @property {{category: string, colour: string|null, passengerWording: string}} [claim]
 * @property {DetectedItem|null} [detectedItem]
 * @property {"safe_status" | "clarification" | "manual_review"} responseType
 * @property {string} safePassengerMessage
 * @property {string|null} clarificationQuestion
 * @property {string|null} manualReviewReason
 * @property {Array<{eventId: string, eventType: string, occurredAt: string, actorType: string, note: string, status?: CaseStatus}>} auditTimeline
 * @property {string} [updatedAt]
 */
/**
 * @typedef {object} MockAlert
 * @property {string} alertId
 * @property {string} caseId
 * @property {string} tripId
 * @property {string} assignedDriverId
 * @property {string} assignedVehicleId
 * @property {string} createdAt
 * @property {string} updatedAt
 * @property {string|null} readAt
 * @property {AlertStatus} alertStatus
 * @property {CaseStatus} caseStatus
 * @property {{category: string, colour: string, seatAreaHint: string, imageUrl: string, imageAlt: string}} detectedItem
 * @property {DriverAction[]} allowedActions
 * @property {string|null} outcomeMessage
 */

const demoDriver = Object.freeze({ driverId: "DRIVER-MOCK-001", name: "Demo Driver" });
const demoVehicle = Object.freeze({ vehicleId: "VEHICLE-MOCK-204", label: "Vehicle DXB-204" });
const simulatedCrop = Object.freeze({
  imageUrl: "/assets/mock/black-bag-safe-crop.png",
  imageAlt: "Synthetic close crop of a plain black shoulder bag on a blurred fabric seat.",
});
const resolveSimulatedCrop = () => simulatedCrop;
const imageRejectedMessage = "Only JPEG or PNG images up to 5 MB are accepted.";
const privacyBlockedMessage = "This image could not be safely processed, so it was not saved. Operations has been notified.";

/** @returns {MockCase[]} */
const loadMockCases = () => {
  const fileContents = fs.readFileSync(mockCasesPath, "utf8");
  /** @type {MockCase[]} */
  const mockCases = JSON.parse(fileContents);
  return mockCases;
};

/** @param {http.ServerResponse} response @param {number} statusCode @param {unknown} payload */
const sendJson = (response, statusCode, payload) => {
  response.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Cross-Origin-Resource-Policy": "same-origin",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(payload));
};

/** @param {http.IncomingMessage} request @returns {boolean} */
const isLocalRequest = (request) => {
  const authority = request.headers.host ?? "";
  if (!/^(?:localhost|127\.0\.0\.1|\[::1\]|api)(?::\d{1,5})?$/i.test(authority)) return false;
  const origin = URL.parse(`http://${authority}`)?.origin;
  return origin !== undefined && (request.headers.origin === undefined || request.headers.origin === origin);
};

/** @param {http.ServerResponse} response @param {unknown} error @param {string} code */
const rejectBody = (response, error, code) => {
  if (error instanceof PayloadTooLargeError) {
    response.setHeader("Connection", "close");
    return sendJson(response, 413, { error: "request_too_large" });
  }
  if (!(error instanceof InvalidBodyError)) throw error;
  return sendJson(response, 400, { error: code, message: error.message });
};

/**
 * @param {http.IncomingMessage} request
 * @param {http.ServerResponse} response
 * @returns {Promise<unknown>}
 */
const readModelBody = async (request, response) => {
  const contentType = (request.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (contentType !== "application/json") {
    sendJson(response, 415, { error: "unsupported_content_type", message: "Request must use application/json." });
    return undefined;
  }
  try {
    return await readJsonBody(request);
  } catch (error) {
    if (error instanceof PayloadTooLargeError) {
      response.setHeader("Connection", "close");
      sendJson(response, 413, { error: "request_too_large" });
    } else if (error instanceof InvalidBodyError) sendJson(response, 400, { error: "invalid_json" });
    else throw error;
    return undefined;
  }
};

const modelMessages = {
  evidence: {
    failed: "The evidence image could not be described.",
    invalid: "The model returned an invalid evidence description.",
  },
  claim: {
    failed: "The passenger claim could not be parsed.",
    invalid: "The model returned an invalid passenger claim.",
  },
};

/** @typedef {ReturnType<typeof createCaseModels>} CaseModels */
/**
 * @param {http.ServerResponse} response
 * @param {Awaited<ReturnType<CaseModels["describe"] | CaseModels["parse"]>>} result
 * @param {{failed: string, invalid: string}} messages
 * @returns {void}
 */
const sendModelResult = (response, result, messages) => {
  switch (result.status) {
    case "ok":
      return sendJson(response, 200, result.payload);
    case "failed": {
      const unavailable = ["llm_unavailable", "llm_not_configured"].includes(result.reason);
      return sendJson(response, unavailable ? 503 : 502, { error: result.reason, message: messages.failed });
    }
    case "invalid_output":
      return sendJson(response, 502, { error: "invalid_model_output", message: messages.invalid });
    case "case_not_found":
      return sendJson(response, 404, { error: "case_not_found", message: "No case exists for this ID." });
    case "image_not_found":
      return sendJson(response, 404, { error: "image_not_found", message: "No redaction-approved image exists for this case and image ID." });
    case "image_read_failed":
      return sendJson(response, 500, { error: "image_read_failed", message: "The stored image could not be read." });
  }
};

/**
 * @param {unknown} value
 * @returns {value is {
 *   tripId: string,
 *   description: string,
 *   language: string,
 *   imageConsent?: string,
 *   image?: { buffer: Buffer, filename: string, mimeType: string }
 * }}
 */

const isMultipartClaimRequest = (value) => {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const body = /** @type {Record<string, unknown>} */ (value);

  if (typeof body.tripId !== "string" || body.tripId.trim() === "") { return false;}
  if (typeof body.description !== "string" || body.description.trim() === "") {return false;}
  if (typeof body.language !== "string" || body.language.trim() === "") {return false;}
  if (body.imageConsent !== undefined && typeof body.imageConsent !== "string") {return false;}
    const hasImage = body.image !== undefined && body.image !== null;
  if (hasImage) {
    const image = body.image;
    if (
      typeof image !== "object" ||
      !Buffer.isBuffer(image.buffer) ||
      typeof image.filename !== "string" ||
      typeof image.mimeType !== "string"
    ) {
      return false;
    }
    if (body.imageConsent !== "true") return false;
  }
  return true;
};


/**
 * Validate the actual file signature instead of trusting the filename
 * or browser-supplied MIME type.
 *
 * @param {{ buffer: Buffer, filename: string, mimeType: string }} image
 * @returns {string | null}
 */
const validateUploadedImage = (image) => {
  const { buffer, mimeType } = image;

  if (buffer.length === 0) {
    return "The uploaded image is empty.";
  }

  if (buffer.length > 5 * 1024 * 1024) {
    return "Image must be 5 MB or smaller.";
  }

  // JPEG signature: FF D8 FF
  const isJpeg =
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff;

  // PNG signature: 89 50 4E 47 0D 0A 1A 0A
  const isPng =
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    );

  // WebP: "RIFF" followed by a file size and "WEBP"
  const isWebp =
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP";

  const detectedType = isJpeg
    ? "image/jpeg"
    : isPng
      ? "image/png"
      : isWebp
        ? "image/webp"
        : null;

  if (detectedType === null) {
    return "Unsupported or invalid image. Upload a valid JPG, PNG, or WebP file.";
  }

  if (mimeType !== detectedType) {
    return "The uploaded file type does not match its contents.";
  }

  return null;
};

/** @param {unknown} value @returns {value is {tripId: string, sourceType: import("./cases-repo").CaseSourceType}} */
const isCreateCaseRequest = (value) => typeof value === "object" && value !== null
  && "tripId" in value && typeof value.tripId === "string"
  && "sourceType" in value && isCaseSourceType(value.sourceType);

/** @param {unknown} value @returns {value is {action: DriverAction}} */
const isDriverActionRequest = (value) => typeof value === "object" && value !== null
  && "action" in value && typeof value.action === "string" && driverActions.some((action) => action === value.action);

/** @param {MockCase} mockCase @returns {Record<string, unknown>} */
const passengerCaseView = (mockCase) => ({
  tripId: mockCase.tripId,
  caseId: mockCase.caseId,
  status: mockCase.status,
  language: mockCase.language,
  responseType: mockCase.responseType,
  safePassengerMessage: passengerMessage(mockCase.status, mockCase.safePassengerMessage),
  clarificationQuestion: mockCase.clarificationQuestion,
  history: mockCase.auditTimeline.map((event) => ({eventType: event.eventType, occurredAt: event.occurredAt, status: event.status ?? null,
  })),
});

/** @param {CaseStatus} status @param {string} defaultMessage @returns {string} */
const passengerMessage = (status, defaultMessage) => {
  if (status === "driver_alerted" || status === "secured") {
    return "Your report is being reviewed. We will share next steps when available.";
  }
  if (status === "manual_review") {
    return "Your report has been sent for review. No action is needed unless our team contacts you.";
  }
  return defaultMessage;
};

/** @param {MockCase} mockCase @returns {mockCase is MockCase & {detectedItem: DetectedItem & {image: SafeItemImage}}} */
const hasSafeDriverEvidence = (mockCase) => mockCase.detectedItem !== null
  && mockCase.detectedItem !== undefined
  && mockCase.detectedItem.noItem === false
  && mockCase.detectedItem.image !== undefined
  && mockCase.detectedItem.image.privacyStatus === "passed";

/** @param {MockCase} mockCase @param {string} occurredAt @param {string} eventId @returns {MockCase} */
const routeCaseToOperations = (mockCase, occurredAt, eventId) => ({
  ...mockCase,
  status: "manual_review",
  updatedAt: occurredAt,
  manualReviewReason: "driver_alert_evidence_unavailable",
  auditTimeline: [...mockCase.auditTimeline, {
    eventId,
    eventType: "manual_review_requested",
    occurredAt,
    actorType: "system",
    status: "manual_review",
    note: "Driver alert was not created because safe item evidence is unavailable.",
  }],
});

/** @param {MockCase & {detectedItem: DetectedItem & {image: SafeItemImage}}} mockCase @param {string} occurredAt @returns {MockAlert} */
const createDriverAlert = (mockCase, occurredAt) => ({
  alertId: `ALERT-MOCK-${randomUUID()}`,
  caseId: mockCase.caseId,
  tripId: mockCase.tripId,
  assignedDriverId: demoDriver.driverId,
  assignedVehicleId: demoVehicle.vehicleId,
  createdAt: occurredAt,
  updatedAt: occurredAt,
  readAt: null,
  alertStatus: "new",
  caseStatus: "driver_alerted",
  detectedItem: {
    category: mockCase.detectedItem.category,
    colour: mockCase.detectedItem.colour,
    seatAreaHint: mockCase.detectedItem.seatAreaHint,
    imageUrl: mockCase.detectedItem.image.imageUrl,
    imageAlt: mockCase.detectedItem.image.imageAlt,
  },
  allowedActions: [...driverActions],
  outcomeMessage: null,
});

/** @param {MockCase} mockCase @param {string} occurredAt @param {string} eventId @returns {MockCase} */
const alertDriverAfterClaim = (mockCase, occurredAt, eventId) => ({
  ...mockCase,
  status: "driver_alerted",
  updatedAt: occurredAt,
  manualReviewReason: null,
  auditTimeline: [...mockCase.auditTimeline,
    { eventId: `${eventId}-claim`, eventType: "claim_submitted", occurredAt, actorType: "passenger", note: "Synthetic passenger report submitted." },
    { eventId, eventType: "driver_alerted", occurredAt, actorType: "system", status: "driver_alerted", note: "Privacy-approved item alert assigned to the demo driver." },
  ],
});

/** @param {MockCase} mockCase @param {DriverAction} action @param {string} occurredAt @param {string} eventId @returns {MockCase} */
const transitionDriverCase = (mockCase, action, occurredAt, eventId) => {
  if (mockCase.status !== "driver_alerted") {
    throw new Error(`Case ${mockCase.caseId} cannot accept a driver action from status ${mockCase.status}.`);
  }
  const transition = driverTransitions[action];
  return {
    ...mockCase,
    status: transition.status,
    updatedAt: occurredAt,
    manualReviewReason: transition.manualReviewReason,
    auditTimeline: [...mockCase.auditTimeline, { eventId, eventType: transition.eventType, occurredAt, actorType: "driver", status: transition.status, note: transition.note }],
  };
};

/** @param {MockAlert} alert @returns {Record<string, unknown>} */
const driverAlertView = (alert) => ({
  alertId: alert.alertId,
  caseId: alert.caseId,
  tripId: alert.tripId,
  createdAt: alert.createdAt,
  updatedAt: alert.updatedAt,
  readAt: alert.readAt,
  alertStatus: alert.alertStatus,
  caseStatus: alert.caseStatus,
  detectedItem: alert.detectedItem,
  allowedActions: alert.allowedActions,
  outcomeMessage: alert.outcomeMessage,
});

/** @param {{db: import("node:sqlite").DatabaseSync, dataDir: string}} dependencies @returns {http.RequestListener} */
const createRequestHandler = ({ db, dataDir, describeEvidenceService = describeEvidence, parseClaimService = parseClaim, rideDemoEnabled = modelUploads, detectRideItems = detectItems }) => {
  // The ride demo always uses the trained detector: the simulation has no before/after photos.
  const rideDemo = createRideDemo({ db, dataDir, driverId: demoDriver.driverId, vehicleId: demoVehicle.vehicleId, detect: detectRideItems });
  const caseModels = createCaseModels({ db, dataDir, describeEvidenceService, parseClaimService });
  // Matching reads evidence_described, so a detected item gets its description once, in the
  // background: the upload never waits on the model, and a failure is already audited as
  // evidence_description_failed. No item (case closed) or a replayed upload: nothing to describe.
  const describeDetectedImage = (/** @type {string} */ caseId, /** @type {string} */ imageId) => {
    if (getCase(db, caseId)?.status === "closed") return;
    if (listAuditEvents(db, caseId).some((event) => event.eventType === "evidence_described" && event.details?.input?.imageId === imageId)) return;
    caseModels.describe(caseId, imageId).catch((error) => console.error(`Describing ${imageId} failed:`, error));
  };
  const describeLimiter = createRateLimiter({
    limit: Number(process.env.DESCRIBE_RATE_LIMIT ?? 5),
    windowMs: 60_000,
  });

  const claimLimiter = createRateLimiter({
    limit: Number(process.env.PARSE_CLAIM_RATE_LIMIT ?? 10),
    windowMs: 60_000,
  });

  const ownershipChat = createOwnershipChat();
  const chatLimiter = createRateLimiter({
    limit: Number(process.env.OWNERSHIP_CHAT_RATE_LIMIT ?? 20),
    windowMs: 60_000,
  });

  const enforceRateLimit = (limiter, request, response, scope) => {
    // Use the direct TCP peer address. Do not trust arbitrary X-Forwarded-For headers.
    const clientIp = request.socket.remoteAddress ?? "unknown";
    const result = limiter.check(`${scope}:${clientIp}`);

    if (result.allowed) return true;

    const retryAfterSeconds = Math.max(
      1,
      Math.ceil(result.retryAfterMs / 1000),
    );

    response.setHeader("Retry-After", String(retryAfterSeconds));

    sendJson(response, 429, {
      error: "rate_limit_exceeded",
      message: "Too many requests. Please try again later.",
      retryAfterSeconds,
    });

    return false;
  };

  /** @type {MockCase[]} */
  let mockCases = loadMockCases();
  /** @type {MockAlert[]} */
  let alerts = [];

  /** @param {string} tripId @returns {MockCase|null} */
  const findCase = (tripId) => mockCases.find((entry) => entry.tripId === tripId) ?? null;
  /** @param {MockCase} nextCase @returns {void} */
  const replaceCase = (nextCase) => { mockCases = mockCases.map((entry) => entry.tripId === nextCase.tripId ? nextCase : entry); };
  /** @param {string} alertId @returns {MockAlert|null} */
  const findAlert = (alertId) => alerts.find((alert) => alert.alertId === alertId && alert.assignedDriverId === demoDriver.driverId) ?? null;
  /** @param {MockAlert} nextAlert @returns {void} */
  const replaceAlert = (nextAlert) => { alerts = alerts.map((alert) => alert.alertId === nextAlert.alertId ? nextAlert : alert); };

  /** Alerts the driver when safe evidence exists, otherwise hands the case to operations. @param {MockCase} mockCase @param {string} occurredAt @returns {MockCase} */
  const routeMockClaim = (mockCase, occurredAt) => {
    if (!hasSafeDriverEvidence(mockCase)) {
      const reviewedCase = routeCaseToOperations(mockCase, occurredAt, `EVENT-MOCK-${randomUUID()}`);
      replaceCase(reviewedCase);
      return reviewedCase;
    }
    const alertedCase = alertDriverAfterClaim(mockCase, occurredAt, `EVENT-MOCK-${randomUUID()}`);
    replaceCase(alertedCase);
    alerts = [...alerts, createDriverAlert(alertedCase, occurredAt)];
    return alertedCase;
  };

  const driverInbox = createDriverInbox(db, demoDriver.driverId);
  const handleMatching = createMatchingRoutes({ db });

  return async (request, response) => {
    if (!isLocalRequest(request)) {
      return sendJson(response, 403, { error: "request_not_local", message: "Use the local TripTrace origin." });
    }
    const target = request.url ?? "/";
    const requestUrl = target.startsWith("/") && URL.parse(target, "http://localhost");
    try {
      if (!requestUrl || requestUrl.origin !== "http://localhost") throw new URIError("Invalid request target.");
      decodeURI(requestUrl.pathname);
    } catch (error) {
      if (!(error instanceof URIError)) throw error;
      return sendJson(response, 400, { error: "invalid_request_target", message: "The request path is invalid." });
    }
    if (await handleMatching(request, response, requestUrl)) return;
    if (request.method === "GET" && requestUrl.pathname === "/health") return sendJson(response, 200, { status: "ok" });

    if (request.method === "GET" && requestUrl.pathname === "/v1/evidence-results") {
      return sendJson(response, 200, { results: listEvidenceResults(db) });
    }

    if (request.method === "POST" && requestUrl.pathname === "/v1/trips") {
      return sendJson(response, 201, createTrip(db, new Date()));
    }
    if (request.method === "GET" && requestUrl.pathname === "/v1/trips/samples") {
      return sendJson(response, 200, { tripIds: listSampleTripIds(db) });
    }
    const tripMatch = requestUrl.pathname.match(/^\/v1\/trips\/([^/]+)$/);
    if (request.method === "GET" && tripMatch) {
      const trip = getTrip(db, decodeURIComponent(tripMatch[1]));
      if (trip === null) return sendJson(response, 404, { error: "trip_not_found", message: "No trip exists for this ID." });
      return sendJson(response, 200, trip);
    }

    if (request.method === "POST" && requestUrl.pathname === "/v1/cases") {
      /** @type {unknown} */ let body;
      try { body = await readJsonBody(request); } catch (error) { return rejectBody(response, error, "invalid_json"); }
      if (!isCreateCaseRequest(body)) return sendJson(response, 400, { error: "invalid_case", message: `A string tripId and a sourceType of ${caseSourceTypes.join(" or ")} are required.` });
      try {
        return sendJson(response, 201, createCase(db, { tripId: body.tripId, sourceType: body.sourceType }, new Date()));
      } catch (error) {
        if (error instanceof TripNotFoundError) return sendJson(response, 404, { error: "trip_not_found", message: "No trip exists for this ID." });
        throw error;
      }
    }
    const caseImagesMatch = requestUrl.pathname.match(/^\/v1\/cases\/([^/]+)\/images$/);
    if (request.method === "POST" && caseImagesMatch) {
      const caseId = decodeURIComponent(caseImagesMatch[1]);
      // Cheap checks first, before reading any bytes.
      if (getCase(db, caseId) === null) return sendJson(response, 404, { error: "case_not_found", message: "No case exists for this ID." });
      const contentType = (request.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      if (!isImageContentType(contentType)) return sendJson(response, 415, { error: "unsupported_image_type", message: imageRejectedMessage });
      if (Number(request.headers["content-length"] ?? 0) > maxImageBytes) {
        response.setHeader("Connection", "close");
        return sendJson(response, 413, { error: "image_too_large", message: imageRejectedMessage });
      }
      /** @type {Buffer} */ let bytes;
      try { bytes = await readBinaryBody(request, maxImageBytes); } catch (error) {
        if (error instanceof PayloadTooLargeError) {
          response.setHeader("Connection", "close");
          return sendJson(response, 413, { error: "image_too_large", message: imageRejectedMessage });
        }
        throw error;
      }
      if (bytes.byteLength === 0) return sendJson(response, 400, { error: "empty_image", message: "The request did not include an image." });
      if (!bytesMatchContentType(bytes, contentType)) return sendJson(response, 415, { error: "unsupported_image_type", message: imageRejectedMessage });
      try {
        const upload = { caseId, contentType, bytes };
        const now = new Date();
        if (!(simulateUploads && getCase(db, caseId)?.sourceType === "detection")) {
          return sendJson(response, 201, await saveCaseImage(db, dataDir, upload, now));
        }
        const image = await saveDetectionUpload({
          db, dataDir, provider: detectionProvider, driverId: demoDriver.driverId, vehicleId: demoVehicle.vehicleId, resolveApprovedCrop: resolveSimulatedCrop,
        }, upload, now);
        describeDetectedImage(caseId, image.imageId);
        return sendJson(response, 201, image);
      } catch (error) {
        if (error instanceof CaseNotFoundError) return sendJson(response, 404, { error: "case_not_found", message: "No case exists for this ID." });
        if (error instanceof UnsupportedFixtureError) return sendJson(response, 422, { error: "unsupported_demo_fixture", message: error.message });
        if (error instanceof DetectorUnavailableError) {
          return sendJson(response, 503, { error: "detection_unavailable", message: "Item detection is temporarily unavailable. No image was saved. Try the upload again." });
        }
        if (error instanceof DetectionConflictError) return sendJson(response, 409, { error: "detection_conflict", message: error.message });
        if (error instanceof PrivacyBlockedError) {
          const message = simulateUploads && error.unavailable && getCase(db, caseId)?.status === "detected"
            ? "Privacy processing is temporarily unavailable. No image was saved. Try the upload again."
            : privacyBlockedMessage;
          return sendJson(response, error.unavailable ? 503 : 422, { error: "privacy_check_failed", message });
        }
        throw error;
      }

    }
    const describeMatch = requestUrl.pathname.match(/^\/v1\/cases\/([^/]+)\/describe$/);
    if (request.method === "POST" && describeMatch) {
      const caseId = decodeURIComponent(describeMatch[1]);
      if (!enforceRateLimit(describeLimiter, request, response, "describe")) return;
      const body = await readModelBody(request, response);
      if (body === undefined) return;
      if (typeof body !== "object" || body === null || Array.isArray(body) || Object.keys(body).length !== 1
        || !("imageId" in body) || typeof body.imageId !== "string" || body.imageId.trim() === "") {
        return sendJson(response, 400, { error: "invalid_describe_request", message: "A non-empty imageId is required." });
      }
      if (body.imageId.length > 128) return sendJson(response, 400, { error: "invalid_image_id" });
      return sendModelResult(response, await caseModels.describe(caseId, body.imageId), modelMessages.evidence);
    }

    const parseClaimMatch = requestUrl.pathname.match(/^\/v1\/cases\/([^/]+)\/parse-claim$/);
    if (request.method === "POST" && parseClaimMatch) {
      const caseId = decodeURIComponent(parseClaimMatch[1]);
      if (!enforceRateLimit(claimLimiter, request, response, "parse-claim")) return;
      const body = await readModelBody(request, response);
      if (body === undefined) return;
      if (typeof body !== "object" || body === null || Array.isArray(body) || Object.keys(body).length !== 1
        || !("description" in body) || typeof body.description !== "string" || body.description.trim() === "") {
        return sendJson(response, 400, { error: "invalid_claim_request", message: "A non-empty description is required." });
      }

      const description = body.description.trim();
      if (description.length > maxClaimChars) return sendJson(response, 400, { error: "claim_too_long", message: `Description must not exceed ${maxClaimChars} characters.` });
      return sendModelResult(response, await caseModels.parse(caseId, description), modelMessages.claim);
    }

    const timelineMatch = requestUrl.pathname.match(/^\/v1\/cases\/([^/]+)\/timeline$/);
    if (request.method === "GET" && timelineMatch) {
      const timeline = getCaseTimeline(db, decodeURIComponent(timelineMatch[1]));
      if (timeline === null) return sendJson(response, 404, { error: "case_not_found", message: "No case exists for this ID." });
      return sendJson(response, 200, timeline);
    }
    const imageMatch = requestUrl.pathname.match(/^\/v1\/images\/([^/]+)$/);
    if (request.method === "GET" && imageMatch) {
      const id = decodeURIComponent(imageMatch[1]);
      // Crops are served only while their source image is servable; both are checked against their type.
      const crop = id.startsWith("CROP-") ? getServableCrop(db, id) : null;
      const stored = crop !== null
        ? { image: { contentType: crop.contentType }, bytes: await readObject(dataDir, crop.storageKey) }
        : id.startsWith("CROP-") ? null : await readServableImage(db, dataDir, id);
      if (stored === null) return sendJson(response, 404, { error: "image_not_found", message: "No image exists for this ID." });
      const { image, bytes } = stored;
      if (!bytesMatchContentType(bytes, image.contentType)) throw new Error("Stored crop does not match its recorded content type.");
      response.writeHead(200, {
        "Content-Type": image.contentType,
        "Content-Length": bytes.byteLength,
        // Never let a browser guess a different type, and never cache case evidence in shared caches.
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
        "Cross-Origin-Resource-Policy": "same-origin",
      });
      return response.end(bytes);
    }
    const storedCaseMatch = requestUrl.pathname.match(/^\/v1\/cases\/([^/]+)$/);
    if (request.method === "GET" && storedCaseMatch) {
      const storedCase = getCase(db, decodeURIComponent(storedCaseMatch[1]));
      if (storedCase === null) return sendJson(response, 404, { error: "case_not_found", message: "No case exists for this ID." });
      // Images are included so the case-history screen needs one request, not two.
      return sendJson(response, 200, { ...storedCase, images: listCaseImages(db, storedCase.caseId) });
    }

    // Evidence records for the Results screen (docs/phase-4-evidence-contract.md). Operations
    // views, like the timeline: passenger screens must not use them.
    if (request.method === "GET" && requestUrl.pathname === "/v1/evidence") {
      const limit = Math.min(Math.max(Number(requestUrl.searchParams.get("limit")) || 50, 1), 200);
      return sendJson(response, 200, { records: listEvidence(db, limit) });
    }
    const evidenceMatch = requestUrl.pathname.match(/^\/v1\/cases\/([^/]+)\/evidence$/);
    if (request.method === "GET" && evidenceMatch) {
      const caseId = decodeURIComponent(evidenceMatch[1]);
      if (getCase(db, caseId) === null) return sendJson(response, 404, { error: "case_not_found", message: "No case exists for this ID." });
      const record = getCaseEvidence(db, caseId);
      if (record === null) return sendJson(response, 404, { error: "evidence_not_found", message: "This case has no detection result yet." });
      return sendJson(response, 200, record);
    }

    // Ownership chat: the model questions the passenger about a found ride-demo item and decides.
    if (request.method === "POST" && requestUrl.pathname === "/v1/ownership-chats") {
      const body = await readModelBody(request, response);
      if (body === undefined) return;
      if (typeof body !== "object" || body === null || typeof body.scenarioId !== "string") {
        return sendJson(response, 400, { error: "invalid_chat_request", message: "A scenarioId is required." });
      }
      try {
        return sendJson(response, 201, ownershipChat.start(body.scenarioId, body.language));
      } catch (error) {
        if (error instanceof ChatError) return sendJson(response, 404, { error: error.code, message: error.message });
        throw error;
      }
    }
    const chatMatch = requestUrl.pathname.match(/^\/v1\/ownership-chats\/([^/]+)\/messages$/);
    if (request.method === "POST" && chatMatch) {
      if (!enforceRateLimit(chatLimiter, request, response, "ownership-chat")) return;
      const body = await readModelBody(request, response);
      if (body === undefined) return;
      if (typeof body !== "object" || body === null || typeof body.text !== "string") {
        return sendJson(response, 400, { error: "invalid_message", message: "A text message is required." });
      }
      try {
        const result = await ownershipChat.reply(decodeURIComponent(chatMatch[1]), body.text);
        if (result.status === "ok") return sendJson(response, 200, result.payload);
        const unavailable = ["llm_unavailable", "llm_not_configured"].includes(result.reason);
        return sendJson(response, unavailable ? 503 : 502, { error: result.reason, message: "The assistant could not answer. Please send your message again." });
      } catch (error) {
        if (error instanceof ChatError) {
          const status = { chat_not_found: 404, chat_finished: 409, invalid_message: 400 }[error.code] ?? 400;
          return sendJson(response, status, { error: error.code, message: error.message });
        }
        throw error;
      }
    }

    if (requestUrl.pathname.startsWith("/v1/rides")) {
      if (!rideDemoEnabled) return sendJson(response, 503, { error: "ride_demo_unavailable", message: "The ride demo needs the trained detector (TRIPTRACE_MODEL_DETECTION=1)." });
      const rideNotFound = () => sendJson(response, 404, { error: "trip_not_found", message: "No trip exists for this ID." });
      try {
        if (request.method === "POST" && requestUrl.pathname === "/v1/rides") return sendJson(response, 201, rideDemo.startRide(new Date()));
        if (request.method === "POST" && requestUrl.pathname === "/v1/rides/claims") {
          /** @type {unknown} */ let body;
          try { body = await readJsonBody(request); } catch (error) { return rejectBody(response, error, "invalid_json"); }
          if (!isRideClaim(body)) return sendJson(response, 400, { error: "invalid_claim", message: `A Trip ID, an item category and a description of at most ${maxDescriptionChars} characters are required.` });
          return sendJson(response, 200, rideDemo.submitClaim({ tripId: body.tripId.trim().toUpperCase(), category: body.category, description: body.description.trim() }, new Date()));
        }
        const rideMatch = requestUrl.pathname.match(/^\/v1\/rides\/([^/]+)$/);
        if (request.method === "GET" && rideMatch) return sendJson(response, 200, rideDemo.getRide(decodeURIComponent(rideMatch[1])));
        const photoMatch = requestUrl.pathname.match(/^\/v1\/rides\/([^/]+)\/photos\/([^/]+)$/);
        if (photoMatch && ridePhases.includes(photoMatch[2])) {
          const tripId = decodeURIComponent(photoMatch[1]);
          const phase = /** @type {import("./ride-demo").RidePhase} */ (photoMatch[2]);
          if (request.method === "GET") {
            const photo = rideDemo.getPhoto(tripId, phase);
            if (photo === null) return sendJson(response, 404, { error: "photo_not_found", message: "This photo has not been taken yet." });
            const bytes = await readObject(dataDir, photo.storageKey);
            response.writeHead(200, { "Content-Type": photo.contentType, "Content-Length": bytes.byteLength, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, no-store" });
            return response.end(bytes);
          }
          if (request.method === "POST") {
            const contentType = (request.headers["content-type"] ?? "").split(";")[0].trim().toLowerCase();
            if (!isImageContentType(contentType)) return sendJson(response, 415, { error: "unsupported_image_type", message: imageRejectedMessage });
            /** @type {Buffer} */ let bytes;
            try { bytes = await readBinaryBody(request, maxImageBytes); } catch (error) {
              if (error instanceof PayloadTooLargeError) return sendJson(response, 413, { error: "image_too_large", message: imageRejectedMessage });
              throw error;
            }
            if (bytes.byteLength === 0 || !bytesMatchContentType(bytes, contentType)) return sendJson(response, 415, { error: "unsupported_image_type", message: imageRejectedMessage });
            return sendJson(response, 201, await rideDemo.takePhoto(tripId, phase, { bytes, contentType }, new Date()));
          }
        }
      } catch (error) {
        if (error instanceof RideNotFoundError) return rideNotFound();
        if (error instanceof RideStepError) return sendJson(response, 409, { error: error.code, message: error.message });
        if (error instanceof DetectorUnavailableError) return sendJson(response, 503, { error: "detection_unavailable", message: "Item detection is temporarily unavailable. No photo was saved. Try again." });
        if (error instanceof PrivacyBlockedError) {
          return sendJson(response, error.unavailable ? 503 : 422, { error: "privacy_check_failed", message: error.unavailable ? "Privacy redaction is unavailable, so the photo was not saved. Try again." : "This photo could not be safely redacted, so it was not saved. Retake it." });
        }
        throw error;
      }
      return sendJson(response, 404, { error: "not_found", message: "The requested endpoint does not exist." });
    }

    if (request.method === "GET" && requestUrl.pathname === "/v1/driver/demo-config") {
      return sendJson(response, 200, { inbox: persistentInbox ? "persistent" : "mock" });
    }
    if (persistentInbox && request.method === "GET" && requestUrl.pathname === "/v1/driver/alerts") {
      return sendJson(response, 200, { alerts: driverInbox.list() });
    }
    const persistentAlertMatch = requestUrl.pathname.match(/^\/v1\/driver\/alerts\/([^/]+)(?:\/(read|actions))?$/);
    if (persistentInbox && persistentAlertMatch) {
      const [, encodedAlertId, operation] = persistentAlertMatch;
      const alertId = decodeURIComponent(encodedAlertId);
      const alert = driverInbox.get(alertId);
      if (alert === null) return sendJson(response, 404, { error: "alert_not_found", message: "No assigned alert exists for this ID." });
      if (request.method === "GET" && operation === undefined) return sendJson(response, 200, alert);
      if (request.method === "POST" && operation === "read") {
        return sendJson(response, 200, driverInbox.acknowledge(alertId, new Date().toISOString()));
      }
      if (request.method === "POST" && operation === "actions") {
        /** @type {unknown} */ let body;
        try { body = await readJsonBody(request); } catch (error) { return rejectBody(response, error, "invalid_json"); }
        if (!isDriverActionRequest(body)) return sendJson(response, 400, { error: "invalid_driver_action", message: "A supported driver action is required." });
        const completed = driverInbox.complete(alertId, body.action, new Date().toISOString());
        if (completed === null) return sendJson(response, 409, { error: "driver_action_not_available", message: "This alert has already been completed." });
        recheckClaims(db, completed.caseId, new Date());
        return sendJson(response, 200, completed);
      }
    }

    if (request.method === "GET" && requestUrl.pathname === "/v1/mock/driver/session") {
      return sendJson(response, 200, { driver: demoDriver, vehicle: demoVehicle });
    }
    if (request.method === "GET" && requestUrl.pathname === "/v1/mock/driver/alerts") {
      const sortedAlerts = alerts.filter((alert) => alert.assignedDriverId === demoDriver.driverId).sort((left, right) => right.createdAt.localeCompare(left.createdAt));
      return sendJson(response, 200, { alerts: sortedAlerts.map(driverAlertView) });
    }

    const readMatch = requestUrl.pathname.match(/^\/v1\/mock\/driver\/alerts\/([^/]+)\/read$/);
    if (request.method === "POST" && readMatch) {
      const alert = findAlert(decodeURIComponent(readMatch[1]));
      if (alert === null) return sendJson(response, 404, { error: "alert_not_found", message: "No assigned mock alert exists for this ID." });
      const occurredAt = new Date().toISOString();
      const nextAlert = alert.readAt === null ? { ...alert, readAt: occurredAt, updatedAt: occurredAt, alertStatus: alert.alertStatus === "new" ? "in_progress" : alert.alertStatus } : alert;
      replaceAlert(nextAlert);
      return sendJson(response, 200, driverAlertView(nextAlert));
    }

    const actionMatch = requestUrl.pathname.match(/^\/v1\/mock\/driver\/alerts\/([^/]+)\/actions$/);
    if (request.method === "POST" && actionMatch) {
      const alertId = decodeURIComponent(actionMatch[1]);
      const alert = findAlert(alertId);
      if (alert === null) return sendJson(response, 404, { error: "alert_not_found", message: "No assigned mock alert exists for this ID." });
      /** @type {unknown} */ let body;
      try { body = await readJsonBody(request); } catch (error) { return rejectBody(response, error, "invalid_json"); }
      if (!isDriverActionRequest(body)) return sendJson(response, 400, { error: "invalid_driver_action", message: "A supported driver action is required." });
      const latestAlert = findAlert(alertId);
      if (latestAlert === null) return sendJson(response, 404, { error: "alert_not_found", message: "No assigned mock alert exists for this ID." });
      if (latestAlert.allowedActions.length === 0 || latestAlert.caseStatus !== "driver_alerted") return sendJson(response, 409, { error: "driver_action_not_available", message: "This alert has already been completed." });
      const mockCase = findCase(latestAlert.tripId);
      if (mockCase === null || !hasSafeDriverEvidence(mockCase)) return sendJson(response, 409, { error: "driver_action_not_available", message: "This alert no longer has safe item evidence." });
      const occurredAt = new Date().toISOString();
      const nextCase = transitionDriverCase(mockCase, body.action, occurredAt, `EVENT-MOCK-${randomUUID()}`);
      const nextAlert = { ...latestAlert, updatedAt: occurredAt, readAt: latestAlert.readAt ?? occurredAt, alertStatus: "completed", caseStatus: nextCase.status, allowedActions: [], outcomeMessage: outcomeMessages[body.action] };
      replaceCase(nextCase);
      replaceAlert(nextAlert);
      return sendJson(response, 200, driverAlertView(nextAlert));
    }

    const detailMatch = requestUrl.pathname.match(/^\/v1\/mock\/driver\/alerts\/([^/]+)$/);
    if (request.method === "GET" && detailMatch) {
      const alert = findAlert(decodeURIComponent(detailMatch[1]));
      if (alert === null) return sendJson(response, 404, { error: "alert_not_found", message: "No assigned mock alert exists for this ID." });
      return sendJson(response, 200, driverAlertView(alert));
    }

    const caseMatch = requestUrl.pathname.match(/^\/v1\/mock\/cases\/([^/]+)$/);
    if (request.method === "GET" && caseMatch) {
      const mockCase = findCase(decodeURIComponent(caseMatch[1]));
      if (mockCase === null) return sendJson(response, 404, { error: "trip_not_found", safePassengerMessage: "We could not verify this request from the available information." });
      return sendJson(response, 200, passengerCaseView(mockCase));
    }

    if (request.method === "POST" && requestUrl.pathname === "/v1/mock/claims") {
      /** @type {unknown} */ let body;
      try { body = await readMultipartBody(request); } catch (error) { return rejectBody(response, error, "invalid_multipart"); }
      if (!isMultipartClaimRequest(body)) return sendJson(response, 400, { error: "invalid_claim", message: "A tripId, description, and language are required." });      
      if (body.image !== undefined && body.image !== null) {
        const imageError = validateUploadedImage(body.image);
        if (imageError !== null) {
          return sendJson(response, 400, {
            error: "invalid_image",
            message: imageError,
          });
        }
      }

      const mockCase = findCase(body.tripId);
      if (mockCase === null) return sendJson(response, 404, { error: "trip_not_found", safePassengerMessage: "We could not verify this request from the available information." });
      if (mockCase.status !== "detected") return sendJson(response, 200, passengerCaseView(mockCase));
      return sendJson(response, 200, passengerCaseView(routeMockClaim(mockCase, new Date().toISOString())));
    }

    const replyMatch = requestUrl.pathname.match(/^\/v1\/mock\/cases\/([^/]+)\/clarification$/);
    if (request.method === "POST" && replyMatch) {
      if (!enforceRateLimit(claimLimiter, request, response, "mock-clarification")) return;
      /** @type {unknown} */ let body;
      try { body = await readJsonBody(request); } catch (error) { return rejectBody(response, error, "invalid_json"); }
      const reply = typeof body === "object" && body !== null && "reply" in body && typeof body.reply === "string" ? body.reply.trim() : "";
      if (reply === "" || reply.length > maxReplyChars) return sendJson(response, 400, { error: "invalid_reply", message: `A reply of 1 to ${maxReplyChars} characters is required.` });
      const mockCase = findCase(decodeURIComponent(replyMatch[1]));
      if (mockCase === null) return sendJson(response, 404, { error: "trip_not_found", safePassengerMessage: "We could not verify this request from the available information." });
      if (mockCase.status !== "clarification_needed") return sendJson(response, 409, { error: "clarification_not_pending", message: "This case is not waiting for a reply." });
      const occurredAt = new Date().toISOString();
      // ponytail: the mock path has no claim parser, so the reply text is not stored; the answer only moves the case on.
      // The live flow (conversation.html) re-parses replies through /parse-claim and /passenger-match.
      const answered = {
        ...mockCase, status: "detected", responseType: "safe_status", clarificationQuestion: null,
        auditTimeline: [...mockCase.auditTimeline, { eventId: `EVENT-MOCK-${randomUUID()}`, eventType: "clarification_submitted", occurredAt, actorType: "passenger", note: "Passenger answered the clarification question." }],
      };
      return sendJson(response, 200, passengerCaseView(routeMockClaim(answered, occurredAt)));
    }

    return sendJson(response, 404, { error: "not_found", message: "The requested endpoint does not exist." });
  };
};

const start = async () => {
  const db = openDatabase(dataDir);
  if (seedSamplesOnStartup) {
    try {
      console.log(JSON.stringify({ message: "Sample cases seeded", ...await seedSampleCases(db, dataDir) }));
    } catch (error) {
      db.close();
      throw error;
    }
  }
  const handleRequest = createRequestHandler({ db, dataDir });
  const server = http.createServer((request, response) => {
    // An unexpected error becomes a safe 500 instead of crashing the process and losing every request.
    Promise.resolve(handleRequest(request, response)).catch((error) => {
      console.error(JSON.stringify({ message: "Unhandled request error", method: request.method, errorType: error instanceof Error ? error.name : "unknown" }));
      if (!response.headersSent) sendJson(response, 500, { error: "internal_error", message: "Something went wrong. Please try again." });
      else response.end();
    });
  });
  server.listen(port, host, () => {
    const address = server.address();
    const listeningPort = typeof address === "object" && address !== null ? address.port : port;
    console.log(JSON.stringify({ message: "TripTrace API listening", port: listeningPort }));
  });
};

if (require.main === module) {
  start().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
} else {
  module.exports = {
    alertDriverAfterClaim,
    createDriverAlert,
    createRequestHandler,
    driverAlertView,
    hasSafeDriverEvidence,
    passengerCaseView,
    routeCaseToOperations,
    transitionDriverCase,
  };
}
