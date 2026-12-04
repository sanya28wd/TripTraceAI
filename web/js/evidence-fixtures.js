"use strict";

/*
 * Phase 4 sample evidence for the Results screen.
 *
 * These records follow the proposed evidence contract in docs/phase-4-evidence-contract.md.
 * They stand in for Student C's API until it ships, and they cover the four Friday-checkpoint
 * outcomes: a visible item, a low-confidence item, no item, and a privacy-blocked upload.
 *
 * Rules the UI relies on:
 * - `crop.url` is always a redacted crop. There is no field for the original image.
 * - `confidenceBand` comes from the API. The UI never turns a raw score into a band itself.
 * - If `redaction.status` is not "passed", the UI shows nothing from the image.
 */
window.TT_EVIDENCE_FIXTURES = [
  {
    caseId: "CASE-4001",
    tripId: "TRIP-1001",
    uploadedAt: "2026-11-21T09:12:04.000Z",
    redaction: { status: "passed", maskedRegions: { faces: 1, licensePlates: 0, screens: 0, documents: 0 }, checkedAt: "2026-11-21T09:12:05.100Z" },
    detection: {
      status: "item",
      modelVersion: "detector-dev-0.3",
      items: [{
        category: "bag",
        colour: "black",
        seatAreaHint: "right_seat",
        confidenceBand: "high",
        boundingBox: { x: 0.41, y: 0.38, width: 0.24, height: 0.33 },
        crop: { url: "/assets/mock/black-bag-safe-crop.png", alt: "Redacted crop of a plain black shoulder bag on a fabric seat." },
      }],
    },
    auditTimeline: [
      { eventType: "image_received", occurredAt: "2026-11-21T09:12:04.000Z", actorType: "system" },
      { eventType: "redaction_passed", occurredAt: "2026-11-21T09:12:05.100Z", actorType: "system", note: "1 face masked." },
      { eventType: "redacted_image_stored", occurredAt: "2026-11-21T09:12:05.300Z", actorType: "system" },
      { eventType: "item_detected", occurredAt: "2026-11-21T09:12:06.800Z", actorType: "system", note: "Bag · high confidence." },
    ],
  },
  {
    caseId: "CASE-4002",
    tripId: "TRIP-1002",
    uploadedAt: "2026-11-21T09:40:31.000Z",
    redaction: { status: "passed", maskedRegions: { faces: 0, licensePlates: 0, screens: 1, documents: 0 }, checkedAt: "2026-11-21T09:40:32.000Z" },
    detection: {
      status: "item",
      modelVersion: "detector-dev-0.3",
      items: [{
        category: "electronics_small",
        colour: "unknown",
        seatAreaHint: "floor",
        confidenceBand: "low",
        boundingBox: { x: 0.12, y: 0.71, width: 0.08, height: 0.06 },
        crop: null,
      }],
    },
    auditTimeline: [
      { eventType: "image_received", occurredAt: "2026-11-21T09:40:31.000Z", actorType: "system" },
      { eventType: "redaction_passed", occurredAt: "2026-11-21T09:40:32.000Z", actorType: "system", note: "1 screen masked." },
      { eventType: "redacted_image_stored", occurredAt: "2026-11-21T09:40:32.200Z", actorType: "system" },
      { eventType: "item_detected", occurredAt: "2026-11-21T09:40:33.900Z", actorType: "system", note: "Small electronics · low confidence." },
      { eventType: "clarification_requested", occurredAt: "2026-11-21T09:40:34.100Z", actorType: "system" },
    ],
  },
  {
    caseId: "CASE-4003",
    tripId: "TRIP-1003",
    uploadedAt: "2026-11-21T10:05:12.000Z",
    redaction: { status: "passed", maskedRegions: { faces: 0, licensePlates: 0, screens: 0, documents: 0 }, checkedAt: "2026-11-21T10:05:13.000Z" },
    detection: { status: "no_item", modelVersion: "detector-dev-0.3", items: [] },
    auditTimeline: [
      { eventType: "image_received", occurredAt: "2026-11-21T10:05:12.000Z", actorType: "system" },
      { eventType: "redaction_passed", occurredAt: "2026-11-21T10:05:13.000Z", actorType: "system", note: "Nothing needed masking." },
      { eventType: "redacted_image_stored", occurredAt: "2026-11-21T10:05:13.100Z", actorType: "system" },
      { eventType: "no_item_detected", occurredAt: "2026-11-21T10:05:14.700Z", actorType: "system" },
    ],
  },
  {
    caseId: "CASE-4004",
    tripId: "TRIP-1004",
    uploadedAt: "2026-11-21T10:22:48.000Z",
    redaction: { status: "failed", failureReason: "document_region_unconfirmed", maskedRegions: null, checkedAt: "2026-11-21T10:22:49.400Z" },
    detection: { status: "not_run", modelVersion: null, items: [] },
    auditTimeline: [
      { eventType: "image_received", occurredAt: "2026-11-21T10:22:48.000Z", actorType: "system" },
      { eventType: "redaction_failed", occurredAt: "2026-11-21T10:22:49.400Z", actorType: "system", note: "A possible document could not be confirmed as masked." },
      { eventType: "image_discarded", occurredAt: "2026-11-21T10:22:49.500Z", actorType: "system" },
      { eventType: "case_blocked", occurredAt: "2026-11-21T10:22:49.600Z", actorType: "system" },
    ],
  },
  {
    caseId: "CASE-4005",
    tripId: "TRIP-1005",
    uploadedAt: "2026-11-21T11:02:10.000Z",
    redaction: { status: "passed", maskedRegions: { faces: 0, licensePlates: 0, screens: 0, documents: 1 }, checkedAt: "2026-11-21T11:02:11.000Z" },
    detection: {
      status: "item",
      modelVersion: "detector-dev-0.3",
      items: [{
        category: "wallet",
        colour: "brown",
        seatAreaHint: "seatback_pocket",
        confidenceBand: "medium",
        boundingBox: { x: 0.55, y: 0.22, width: 0.1, height: 0.09 },
        crop: null,
      }],
    },
    auditTimeline: [
      { eventType: "image_received", occurredAt: "2026-11-21T11:02:10.000Z", actorType: "system" },
      { eventType: "redaction_passed", occurredAt: "2026-11-21T11:02:11.000Z", actorType: "system", note: "1 document masked." },
      { eventType: "redacted_image_stored", occurredAt: "2026-11-21T11:02:11.200Z", actorType: "system" },
      { eventType: "item_detected", occurredAt: "2026-11-21T11:02:12.600Z", actorType: "system", note: "Wallet · medium confidence." },
      { eventType: "manual_review_requested", occurredAt: "2026-11-21T11:02:12.700Z", actorType: "system", note: "Sensitive category." },
    ],
  },
];
