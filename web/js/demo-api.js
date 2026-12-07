"use strict";

/*
 * Demo mode for static hosting (for example Vercel), where the TripTrace API is not running.
 *
 * The first /v1/ request goes to the real API. A static host's missing-route response enables
 * the browser adapter for /v1/mock/* requests.
 * Locally with Docker the real API answers, so this never switches on.
 *
 * State is kept in localStorage, so a report made on the passenger page creates an alert in the
 * driver inbox in another tab of the same browser. Nothing leaves the browser.
 * Reset it with ?reset-demo on any page.
 *
 * web/demo/mock-cases.json is a copy of api/mock-data/cases.json (checked by web/results-test.js).
 */
(() => {
  const STORE_KEY = "triptrace.demo.v1";
  const realFetch = window.fetch.bind(window);
  const demoDriver = { driverId: "DRIVER-MOCK-001", name: "Demo Driver" };
  const demoVehicle = { vehicleId: "VEHICLE-MOCK-204", label: "Vehicle DXB-204" };
  const driverActions = ["secure", "no_item", "ask_operations"];
  const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
  let mode = null; // null until decided, then "real" or "demo"
  let memoryState = null;
  let resetPending = new URLSearchParams(window.location.search).has("reset-demo");

  const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
  const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`);

  const save = (state) => {
    memoryState = state;
    try { window.localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch { /* storage blocked: keep it in memory */ }
  };

  const load = async () => {
    try {
      if (resetPending) {
        resetPending = false;
        memoryState = null;
        window.localStorage.removeItem(STORE_KEY);
      }
      const stored = window.localStorage.getItem(STORE_KEY);
      if (stored) return JSON.parse(stored);
    } catch { /* storage blocked or corrupt: start fresh */ }
    if (memoryState) return memoryState;
    const response = await realFetch("/demo/mock-cases.json");
    if (!response.ok) throw new Error(`Demo data failed to load: HTTP ${response.status}`);
    const state = { cases: await response.json(), alerts: [] };
    save(state);
    return state;
  };

  // ── Copies of the server's view and transition rules ─────────────────────
  const passengerMessage = (status, fallback) => {
    if (status === "driver_alerted" || status === "secured") return "Your report is being reviewed. We will share next steps when available.";
    if (status === "manual_review") return "Your report has been sent for review. No action is needed unless our team contacts you.";
    return fallback;
  };

  const passengerCaseView = (c) => ({
    tripId: c.tripId,
    caseId: c.caseId,
    status: c.status,
    language: c.language,
    responseType: c.responseType,
    safePassengerMessage: passengerMessage(c.status, c.safePassengerMessage),
    clarificationQuestion: c.clarificationQuestion,
    history: c.auditTimeline.map((e) => ({ eventType: e.eventType, occurredAt: e.occurredAt, status: e.status ?? null })),
  });

  const hasSafeDriverEvidence = (c) => c.detectedItem != null && c.detectedItem.noItem === false
    && c.detectedItem.image !== undefined && c.detectedItem.image.privacyStatus === "passed";

  const driverAlertView = (a) => ({
    alertId: a.alertId, caseId: a.caseId, tripId: a.tripId, createdAt: a.createdAt, updatedAt: a.updatedAt, readAt: a.readAt,
    alertStatus: a.alertStatus, caseStatus: a.caseStatus, detectedItem: a.detectedItem, allowedActions: a.allowedActions, outcomeMessage: a.outcomeMessage,
  });

  const notFoundTrip = () => json(404, { error: "trip_not_found", safePassengerMessage: "We could not verify this request from the available information." });
  const notFoundAlert = () => json(404, { error: "alert_not_found", message: "No assigned mock alert exists for this ID." });

  const validateClaim = async (form) => {
    const invalid = () => json(400, { error: "invalid_claim", message: "A tripId, description, and language are required." });
    if (!(form instanceof FormData)) return invalid();
    for (const field of ["tripId", "description", "language"]) {
      const value = form.get(field);
      if (typeof value !== "string" || value.trim() === "") return invalid();
    }
    const image = form.get("itemImage");
    if (!(image instanceof File) || !image.name) return null;
    if (form.get("imageConsent") !== "true") return invalid();
    const invalidImage = (message) => json(400, { error: "invalid_image", message });
    if (image.size === 0) return invalidImage("The uploaded image is empty.");
    if (image.size > MAX_IMAGE_BYTES) return invalidImage("Image must be 5 MB or smaller.");
    const signature = String.fromCharCode(...new Uint8Array(await image.slice(0, 12).arrayBuffer()));
    const mime = signature.startsWith("\xff\xd8\xff") ? "image/jpeg"
      : signature.startsWith("\x89PNG\r\n\x1a\n") ? "image/png"
      : signature.startsWith("RIFF") && signature.slice(8) === "WEBP" ? "image/webp" : null;
    if (mime === null) return invalidImage("Unsupported or invalid image. Upload a valid JPG, PNG, or WebP file.");
    if (image.type !== mime) return invalidImage("The uploaded file type does not match its contents.");
    return null;
  };

  const handle = async (method, pathname, init) => {
    const isClaim = method === "POST" && pathname === "/v1/mock/claims";
    if (isClaim) {
      const rejected = await validateClaim(init?.body);
      if (rejected !== null) return rejected;
    }
    const state = await load();
    const findCase = (tripId) => state.cases.find((c) => c.tripId === tripId) ?? null;
    const findAlert = (id) => state.alerts.find((a) => a.alertId === id && a.assignedDriverId === demoDriver.driverId) ?? null;
    const putCase = (next) => { state.cases = state.cases.map((c) => (c.tripId === next.tripId ? next : c)); };
    const putAlert = (next) => { state.alerts = state.alerts.map((a) => (a.alertId === next.alertId ? next : a)); };
    let m;

    if (method === "GET" && pathname === "/v1/driver/demo-config") return json(200, { inbox: "mock" });

    if (method === "GET" && pathname === "/v1/mock/driver/session") return json(200, { driver: demoDriver, vehicle: demoVehicle });

    if (method === "GET" && pathname === "/v1/mock/driver/alerts") {
      const sorted = state.alerts.filter((a) => a.assignedDriverId === demoDriver.driverId).sort((l, r) => r.createdAt.localeCompare(l.createdAt));
      return json(200, { alerts: sorted.map(driverAlertView) });
    }

    if (method === "POST" && (m = pathname.match(/^\/v1\/mock\/driver\/alerts\/([^/]+)\/read$/))) {
      const alert = findAlert(decodeURIComponent(m[1]));
      if (alert === null) return notFoundAlert();
      const now = new Date().toISOString();
      const next = alert.readAt === null ? { ...alert, readAt: now, updatedAt: now, alertStatus: alert.alertStatus === "new" ? "in_progress" : alert.alertStatus } : alert;
      putAlert(next);
      save(state);
      return json(200, driverAlertView(next));
    }

    if (method === "POST" && (m = pathname.match(/^\/v1\/mock\/driver\/alerts\/([^/]+)\/actions$/))) {
      const alert = findAlert(decodeURIComponent(m[1]));
      if (alert === null) return notFoundAlert();
      let body;
      try { body = JSON.parse(String(init?.body ?? "")); } catch { return json(400, { error: "invalid_json", message: "Request body must be valid JSON." }); }
      if (!driverActions.includes(body?.action)) return json(400, { error: "invalid_driver_action", message: "A supported driver action is required." });
      if (alert.allowedActions.length === 0 || alert.caseStatus !== "driver_alerted") return json(409, { error: "driver_action_not_available", message: "This alert has already been completed." });
      const c = findCase(alert.tripId);
      if (c === null || !hasSafeDriverEvidence(c) || c.status !== "driver_alerted") return json(409, { error: "driver_action_not_available", message: "This alert no longer has safe item evidence." });
      const now = new Date().toISOString();
      const transitions = {
        secure: { status: "secured", eventType: "item_secured", note: "Driver confirmed the item is secure for operations guidance.", reason: null },
        no_item: { status: "manual_review", eventType: "manual_review_requested", note: "Driver reported that no item was found.", reason: "driver_reported_no_item" },
        ask_operations: { status: "manual_review", eventType: "manual_review_requested", note: "Driver requested help from operations.", reason: "driver_requested_help" },
      };
      const t = transitions[body.action];
      const nextCase = { ...c, status: t.status, updatedAt: now, manualReviewReason: t.reason, auditTimeline: [...c.auditTimeline, { eventId: `EVENT-DEMO-${uuid()}`, eventType: t.eventType, occurredAt: now, actorType: "driver", status: t.status, note: t.note }] };
      const outcomes = { secure: "Item secured. Operations will provide next steps.", no_item: "No item found was recorded. Operations has been asked to review.", ask_operations: "Your operations help request has been recorded." };
      const nextAlert = { ...alert, updatedAt: now, readAt: alert.readAt ?? now, alertStatus: "completed", caseStatus: nextCase.status, allowedActions: [], outcomeMessage: outcomes[body.action] };
      putCase(nextCase);
      putAlert(nextAlert);
      save(state);
      return json(200, driverAlertView(nextAlert));
    }

    if (method === "GET" && (m = pathname.match(/^\/v1\/mock\/driver\/alerts\/([^/]+)$/))) {
      const alert = findAlert(decodeURIComponent(m[1]));
      return alert === null ? notFoundAlert() : json(200, driverAlertView(alert));
    }

    if (method === "GET" && (m = pathname.match(/^\/v1\/mock\/cases\/([^/]+)$/))) {
      const c = findCase(decodeURIComponent(m[1]));
      return c === null ? notFoundTrip() : json(200, passengerCaseView(c));
    }

    // Same routing as the server's routeMockClaim: alert the driver if safe evidence exists, else operations.
    const routeClaim = (c, now) => {
      if (!hasSafeDriverEvidence(c)) {
        const reviewed = { ...c, status: "manual_review", updatedAt: now, manualReviewReason: "driver_alert_evidence_unavailable", auditTimeline: [...c.auditTimeline, { eventId: `EVENT-DEMO-${uuid()}`, eventType: "manual_review_requested", occurredAt: now, actorType: "system", status: "manual_review", note: "Driver alert was not created because safe item evidence is unavailable." }] };
        putCase(reviewed);
        save(state);
        return json(200, passengerCaseView(reviewed));
      }
      const eventId = `EVENT-DEMO-${uuid()}`;
      const alerted = { ...c, status: "driver_alerted", updatedAt: now, manualReviewReason: null, auditTimeline: [...c.auditTimeline,
        { eventId: `${eventId}-claim`, eventType: "claim_submitted", occurredAt: now, actorType: "passenger", note: "Synthetic passenger report submitted." },
        { eventId, eventType: "driver_alerted", occurredAt: now, actorType: "system", status: "driver_alerted", note: "Privacy-approved item alert assigned to the demo driver." }] };
      const d = alerted.detectedItem;
      state.alerts = [...state.alerts, {
        alertId: `ALERT-DEMO-${uuid()}`, caseId: alerted.caseId, tripId: alerted.tripId, assignedDriverId: demoDriver.driverId, assignedVehicleId: demoVehicle.vehicleId,
        createdAt: now, updatedAt: now, readAt: null, alertStatus: "new", caseStatus: "driver_alerted",
        detectedItem: { category: d.category, colour: d.colour, seatAreaHint: d.seatAreaHint, imageUrl: d.image.imageUrl, imageAlt: d.image.imageAlt },
        allowedActions: [...driverActions], outcomeMessage: null,
      }];
      putCase(alerted);
      save(state);
      return json(200, passengerCaseView(alerted));
    };

    if (isClaim) {
      const c = findCase(init.body.get("tripId"));
      if (c === null) return notFoundTrip();
      if (c.status !== "detected") return json(200, passengerCaseView(c));
      return routeClaim(c, new Date().toISOString());
    }

    if (method === "POST" && (m = pathname.match(/^\/v1\/mock\/cases\/([^/]+)\/clarification$/))) {
      let body;
      try { body = JSON.parse(String(init?.body ?? "")); } catch { return json(400, { error: "invalid_json", message: "Request body must be valid JSON." }); }
      const reply = typeof body?.reply === "string" ? body.reply.trim() : "";
      if (reply === "" || reply.length > 500) return json(400, { error: "invalid_reply", message: "A reply of 1 to 500 characters is required." });
      const c = findCase(decodeURIComponent(m[1]));
      if (c === null) return notFoundTrip();
      if (c.status !== "clarification_needed") return json(409, { error: "clarification_not_pending", message: "This case is not waiting for a reply." });
      const now = new Date().toISOString();
      return routeClaim({ ...c, status: "detected", responseType: "safe_status", clarificationQuestion: null, auditTimeline: [...c.auditTimeline,
        { eventId: `EVENT-DEMO-${uuid()}`, eventType: "clarification_submitted", occurredAt: now, actorType: "passenger", note: "Passenger answered the clarification question." }] }, now);
    }

    return json(404, { error: "not_found", message: "This endpoint isn’t available in demo mode." });
  };

  const announce = () => {
    const show = () => window.TT?.toast?.("Demo mode: data stays in this browser.", "info");
    if (document.readyState === "complete") show(); else window.addEventListener("load", show, { once: true });
  };

  window.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input.url, window.location.href);
    if (url.origin !== window.location.origin || !url.pathname.startsWith("/v1/")) return realFetch(input, init);
    const method = (init?.method ?? (typeof input === "string" ? "GET" : input.method) ?? "GET").toUpperCase();

    if (mode !== "demo") {
      const response = await realFetch(input, init);
      if ((response.headers.get("content-type") ?? "").includes("application/json")) {
        mode = "real";
        return response;
      }
      if (mode === "real" || ![404, 405].includes(response.status)) return response;
      mode = "demo";
      announce();
    }
    return handle(method, url.pathname, init);
  };
})();
