# Phase 4 Evidence Contract

**Status:** Implemented for detection cases. The API serves these records at `GET /v1/evidence` and `GET /v1/cases/{caseId}/evidence` (see the [API contract](api-contract.md#evidence-for-the-results-screen)). The Results screen (`/results/`) reads them and falls back to the sample records in `web/js/evidence-fixtures.js`, keeping its "Sample data" chip, when the API is unreachable or has no detection results.

One record per detection case: its detection upload, or its latest privacy block. Detector items carry `colour: "unknown"`; only an alerted item has a crop. Only a **high**-confidence, non-sensitive item reads as "Item found": medium and low both read as "Possible item — not confident", because medium detections are right less than half the time (see `detector-service/README.md`).

```json
{
  "caseId": "CASE-4001",
  "tripId": "TRIP-1001",
  "uploadedAt": "2026-11-21T09:12:04.000Z",
  "redaction": {
    "status": "passed",
    "maskedRegions": { "faces": 1, "licensePlates": 0, "screens": 0, "documents": 0 },
    "failureReason": null,
    "checkedAt": "2026-11-21T09:12:05.100Z"
  },
  "detection": {
    "status": "item",
    "modelVersion": "detector-dev-0.3",
    "items": [
      {
        "category": "bag",
        "colour": "black",
        "seatAreaHint": "right_seat",
        "confidenceBand": "high",
        "boundingBox": { "x": 0.41, "y": 0.38, "width": 0.24, "height": 0.33 },
        "crop": { "url": "/v1/images/IMG-…", "alt": "Redacted crop of a black bag" }
      }
    ]
  },
  "auditTimeline": [{ "eventType": "redaction_passed", "occurredAt": "…", "actorType": "system", "note": "1 face masked." }]
}
```

## Field rules

| Field | Values | Rule |
| --- | --- | --- |
| `redaction.status` | `pending`, `passed`, `failed` | Only `passed` may expose anything from the image. `failed` blocks the case. |
| `detection.status` | `pending`, `not_run`, `item`, `no_item` | `no_item` is explicit and never has `items`. `not_run` is used when redaction failed. |
| `items[].category` | IDs from `data/labels/item-taxonomy.md` | Anything else is shown as **invalid**, never as an item. |
| `items[].colour` | `data/labels/attribute-vocabulary.md` | `unknown` is shown as "Not determined". |
| `items[].seatAreaHint` | `left_seat`, `right_seat`, `middle_seat`, `floor`, `seatback_pocket`, `unknown` | Drawn on a rear-cabin map. |
| `items[].confidenceBand` | `high`, `medium`, `low` | **Required.** The API turns scores into bands using Student B's thresholds. The UI never shows raw scores and never computes bands itself. |
| `items[].crop` | `{ url, alt }` or `null` | Always a **redacted** crop. There is no field for the original image. |
| `boundingBox` | normalised 0–1 | Stored for audit. Not shown in the UI. |

## How the UI reads a record

Implemented in `web/js/evidence-view.js` and tested by `node web/results-test.js`.

| Record | Outcome shown |
| --- | --- |
| `redaction.status = failed` | **Privacy blocked**. No item fields or crop, even if they are present. |
| `redaction.status` not `passed` | **Checking privacy** |
| `detection.status = no_item` | **No item** with an explanation |
| `detection.status = pending / not_run` | **Detecting** |
| All items `low` | **Low confidence**. Never alerts a driver on its own. |
| Any sensitive category (`phone`, `wallet`, `passport_or_id`, `card`, `medication`, `jewelry_or_valuable`) at any confidence band | **Needs review** |
| Otherwise | **Item found** |
| Unknown category, missing band, unexpected status | **Incomplete**. Nothing is guessed. |

## Proposed audit event types

`image_received`, `redaction_passed`, `redaction_failed`, `redacted_image_stored`, `image_discarded`, `item_detected`, `no_item_detected`, `clarification_requested`, `manual_review_requested`, `case_blocked`.

## Open questions for Student C

1. Endpoint: `GET /v1/cases/{caseId}/evidence` for one case, plus a list endpoint for the Results screen?
2. Can one upload return several items? The UI already supports a list.
3. Should medium-confidence and sensitive results return a crop, or `null` until review?
