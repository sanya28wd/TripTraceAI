# API Contract

The API has two parts:

-   **Phase 3 persistent API (`/v1/trips`, `/v1/cases`, `/v1/images`)**:
    real local storage. Trips, cases, images and audit events are kept
    in SQLite and on disk, so they survive restarts.
-   **Phase 2 mock API (`/v1/mock/...`)**: unchanged. It holds synthetic
    cases and driver alerts in memory, and restarting resets it.

## Phase 3 persistent API

Data lives in `DATA_DIR`, which defaults to `api/storage/`. It is
gitignored and lives in the `api-data` volume under Docker Compose. It
contains `triptrace.sqlite` and an `objects/` folder of uploaded images.
Use staged or synthetic images only.

Every error returns JSON with `error` (a stable code) and `message`
(safe to show to users).

### `POST /v1/trips`

Creates a synthetic trip. There is no request body.

`201` →
`{ "tripId": "TRIP-20261008-7K3F", "createdAt": "2026-10-08T15:21:25.439Z" }`

Trip IDs use the UTC date and 4 characters that exclude the lookalikes
`0 O 1 I L`. They are unique: a taken ID is regenerated.

### `GET /v1/trips/{tripId}`

`200` → the trip, or `404 trip_not_found`.

### `POST /v1/cases`

``` json
{ "tripId": "TRIP-20261008-7K3F", "sourceType": "detection" }
```

  -----------------------------------------------------------------------------
  `sourceType`        Starting `status`   First audit event   Actor
  ------------------- ------------------- ------------------- -----------------
  `detection`         `detected`          `case_created`      system

  `passenger_claim`   `claim_submitted`   `claim_submitted`   passenger
  -----------------------------------------------------------------------------

`201` → the case: `caseId`, `tripId`, `status`, `sourceType`, `privacy`,
`createdAt` and `updatedAt`. The case and its first audit event are
saved together, or not at all.

Errors: `400 invalid_json`, `400 invalid_case` (missing `tripId` or an
unsupported `sourceType`, including `manual_entry`, which has no agreed
starting state), and `404 trip_not_found`.

### `GET /v1/cases/{caseId}`

`200` → the case, plus `images`:
`[{ imageId, caseId, contentType, sizeBytes, sha256, uploadedAt, url }]`,
oldest first. Only images whose redaction status is `passed` are
included. Images that have not passed privacy redaction are not
returned. Returns `404 case_not_found` for an unknown case.

### `POST /v1/cases/{caseId}/images`

Send the **raw image bytes** as the body (not multipart form data), with
`Content-Type: image/jpeg` or `image/png`. Browser example:

``` js
await fetch(`/v1/cases/${caseId}/images`, {
  method: "POST",
  headers: { "Content-Type": file.type },
  body: file
});
```

Before an image is stored, the API sends it to the privacy gateway for
redaction. Redaction happens in memory. **Only the redacted image bytes
are written to storage; the original uploaded bytes are never stored,
logged, or returned.**

`201` →
`{ imageId, caseId, contentType, sizeBytes, sha256, uploadedAt, url }`.

The response `sizeBytes` and `sha256` describe the **redacted image that
was stored**, not the original upload.

This also appends an `image_uploaded` audit event whose `details` are
`imageId`, `contentType`, `sizeBytes` and `sha256`. The original file
name is never stored.

If redaction fails or the privacy gateway is unavailable, the upload is
rejected and nothing is stored.

  --------------------------------------------------------------------------
  Status                  `error`                    When
  ----------------------- -------------------------- -----------------------
  `400`                   `empty_image`              The body is empty

  `404`                   `case_not_found`           The case does not exist

  `413`                   `image_too_large`          Larger than 5 MB

  `415`                   `unsupported_image_type`   Not JPEG/PNG, or the
                                                     bytes do not match the
                                                     declared type

  `422`                   `privacy_check_failed`     The gateway processed
                                                     the image but redaction
                                                     failed. Nothing is
                                                     stored.

  `503`                   `privacy_check_failed`     The privacy gateway is
                                                     unavailable. Nothing is
                                                     stored; retry may
                                                     succeed.
  --------------------------------------------------------------------------

The `413` and `415` responses share one message: "Only JPEG or PNG
images up to 5 MB are accepted."

### `GET /v1/images/{imageId}`

`200` → the **redacted image bytes only**, with their content type,
`X-Content-Type-Options: nosniff` and
`Cache-Control: private, no-store`. Use the `url` from the upload
response directly as an `<img src>`.

Only images whose redaction status is `passed` can be served. Images
that have not passed redaction are blocked from retrieval. Returns
`404 image_not_found` for an unknown image.

### `GET /v1/cases/{caseId}/timeline`

`200` → `{ caseId, tripId, status, auditTimeline: [...] }`. Events are
oldest first, and events from the same millisecond keep the order they
were saved in. Each event has `eventId`, `eventType`, `occurredAt` and
`actorType`, plus `status`, `note` and `details` only when present,
which is the same shape as the mock `auditTimeline` and
[example-case.json](example-case.json). Returns `404 case_not_found` for
an unknown case.

The audit timeline is append-only and is an **operations and
case-history view**. Do not show it on passenger screens.

### Verifying

``` sh
cd api && npm run verify:real
```

This uses a temporary `DATA_DIR`. It creates a trip, a case and an
upload, checks the timeline, restarts the server and checks everything
again.

## Phase 2 mock API

The mock API holds synthetic cases and driver alerts in memory.
Restarting the API resets the demo. It has one fixed session:
`DRIVER-MOCK-001` in `VEHICLE-MOCK-204`.

### Passenger endpoints

#### `GET /v1/mock/cases/{tripId}`

Returns the passenger-safe case projection: `tripId`, `caseId`,
`status`, `language`, `responseType`, `safePassengerMessage`, and
`clarificationQuestion`.

It never returns a driver alert, assignment, item image, image URL,
detector result, confidence, bounding box, audit history, internal
review reason, or passenger claim content.

#### `POST /v1/mock/claims`

Accepts `{ "tripId": "TRIP-1001" }`. The scripted `TRIP-1001` report
records `claim_submitted`, moves the case to `driver_alerted`, and
creates one alert when safe evidence is available. Its passenger
response remains neutral.

If no privacy-approved safe crop is available, the case moves to
`manual_review` with internal reason
`driver_alert_evidence_unavailable`; no driver alert is created.

If an optional image is supplied, this mock endpoint reads it into
memory and discards it. It does not store the image or pass it through
the privacy-redaction pipeline.

### Driver endpoints

#### `GET /v1/mock/driver/session`

Returns the fixed demo driver and vehicle summary.

#### `GET /v1/mock/driver/alerts`

Returns alerts assigned to the fixed session, newest first. Each alert
contains:

-   `alertId`, `caseId`, `tripId`, timestamps, `readAt`, `alertStatus`,
    and `caseStatus`
-   one approved `detectedItem`: `category`, `colour`, `seatAreaHint`,
    `imageUrl`, and `imageAlt`
-   `allowedActions` and an action `outcomeMessage` after completion

The response excludes passenger claim wording and identity, detector
confidence, bounding boxes, model data, raw imagery, alternative items,
and assignment identifiers.

#### `GET /v1/mock/driver/alerts/{alertId}`

Returns one assigned driver-safe alert. Reading this endpoint does not
change its read state.

#### `POST /v1/mock/driver/alerts/{alertId}/read`

Records `readAt` and moves a new alert to `in_progress`.

#### `POST /v1/mock/driver/alerts/{alertId}/actions`

Accepts one of:

``` json
{ "action": "secure" }
```

  ----------------------------------------------------------------------------------
  Action             Case result       Audit event                 Driver
                                                                   confirmation
  ------------------ ----------------- --------------------------- -----------------
  `secure`           `secured`         `item_secured`              Item secured;
                                                                   operations
                                                                   provides next
                                                                   steps.

  `no_item`          `manual_review`   `manual_review_requested`   Operations has
                                       with                        been asked to
                                       `driver_reported_no_item`   review.

  `ask_operations`   `manual_review`   `manual_review_requested`   Help request
                                       with                        recorded.
                                       `driver_requested_help`     
  ----------------------------------------------------------------------------------

The first action completes the alert and removes all allowed actions.
Repeated actions return `409`. The API also rejects alerts outside
`driver_alerted` or missing privacy-approved evidence.

## Safety and scope

The crop at `/assets/mock/black-bag-safe-crop.png` is a committed
synthetic retrieval asset. The fixture never contains raw cabin imagery.
A possible-item association is a demo trigger; it does not determine
ownership or authorize a passenger handover.

The Phase 3 persistent image-upload endpoint performs privacy redaction
before storage. Faces and screens are pixelated, documents are masked,
and image re-encoding removes EXIF and other embedded metadata. Only
images whose redaction status is `passed` can be listed or served
through the persistent API.

The Phase 2 mock API remains unchanged. It does not perform privacy
redaction or EXIF stripping. Any optional image supplied to
`/v1/mock/claims` is read into memory and discarded.

Neither API part has real authentication, WebSockets, device push
notifications, an operations dashboard or live object detection.

Existing images uploaded before the redaction integration are marked
`not_started` and are not listed or served by the updated API. However,
their original files remain physically present in storage until
explicitly deleted. Back up and coordinate before cleaning up old
storage files.

## Opt-in simulated detection

Set `TRIPTRACE_SIMULATED_DETECTION=1` to enable the persistent demo. Use the
existing raw image upload on a case created with `sourceType: "detection"`.
Successful uploads keep the normal `201` image response. The exact bytes of
`web/assets/mock/black-bag-safe-crop.png` produce a candidate and
`web/assets/mock/simulated-empty-seat.png` produce a no-item result. Redaction must
approve the upload before a result is published. An unsupported fixture returns
`422 unsupported_demo_fixture`.

Reposting the same accepted bytes to the same case returns the original image.
A different upload on a completed simulation returns `409 detection_conflict`.
An unavailable privacy gateway returns `503 privacy_check_failed`. The eligible
case can be retried explicitly. A privacy rejection keeps the existing
manual-review route and creates no image or alert.

`GET /v1/driver/demo-config` returns `{"inbox":"persistent"}` when enabled and
`{"inbox":"mock"}` otherwise. Persistent alerts use the existing driver-safe
response shape and acknowledgement/action semantics under `/v1/driver/alerts`.
Only the approved synthetic item crop is shown. The persistent demo uses the
server's existing demo driver and vehicle.

## Opt-in model detection

Set `TRIPTRACE_MODEL_DETECTION=1` and start the `model` Compose profile to run the
trained detector (`detector-service/`, RF-DETR Small, run F) on detection-case
uploads instead of the two-fixture simulation. It accepts any JPEG or PNG and uses
the same upload endpoint, replay, `409 detection_conflict` and persistent driver
inbox as the simulation. The detector receives only the redacted bytes.

The most confident detection decides the route:

| Detector result | Case status | Driver alert | Audit event |
| --- | --- | --- | --- |
| High-confidence item, not a sensitive category | `driver_alerted` | Yes, with a redacted crop served at `/v1/images/CROP-…` | `driver_alerted` |
| Sensitive category (phone, wallet) | `manual_review` | No | `manual_review_requested`, reason `sensitive_item_detected` |
| Medium or low confidence | `manual_review` | No | `manual_review_requested`, reason `low_confidence_detection` |
| Nothing at or above the reporting floor | `closed` | No | `detection_no_item` |

The detector does not report colour, so alerts carry `colour: "unknown"`. If the
detector is unavailable or answers badly, the upload returns
`503 detection_unavailable`, nothing is stored, and the same upload can be retried.
Crops are served only while their source image is servable. Bands, thresholds and
test results are in `detector-service/model-card.json`.

## Evidence for the Results screen

Operations views, like the timeline: passenger screens must not use them. Records
follow [the evidence contract](phase-4-evidence-contract.md).

- `GET /v1/evidence?limit=50`: `{ "records": [...] }`, one per recent detection
  case with a detection result or a privacy block, newest first (limit 1–200).
- `GET /v1/cases/{caseId}/evidence`: that case's record, or `404 evidence_not_found`
  while it has neither.

Raw scores and bounding boxes are not returned. The only image URL is the redacted
crop of an alerted item.

## Ride demo

Needs `TRIPTRACE_MODEL_DETECTION=1`; otherwise every `/v1/rides` endpoint returns
`503 ride_demo_unavailable`. The flow and routing rules are described in [ride-demo.md](ride-demo.md).

- `POST /v1/rides`: `201` with `{ tripId, createdAt, driverId, vehicleId }`.
- `POST /v1/rides/{tripId}/photos/before`, then `.../photos/after`: a raw JPEG or PNG body
  of up to 5 MB. Returns `201` with the ride view, plus `openedCaseId`, which is set when the
  after photo showed a left-behind item. Errors:
  - `409 before_photo_missing` or `409 photo_already_taken`
  - `422` or `503 privacy_check_failed`
  - `503 detection_unavailable`

  In every error case nothing is stored, and the photo can be taken again.
- `GET /v1/rides/{tripId}/photos/{before|after}`: the redacted photo.
- `POST /v1/rides/claims` with `{ tripId, category, description }`. Returns
  `{ tripId, caseId, outcome: "driver_alerted" | "manual_review", passengerMessage }`.
  Errors: `409 ride_not_finished`, `409 claim_already_submitted`, `404 trip_not_found`.
- `GET /v1/rides/{tripId}`: the ride view (operations only). It holds the photos, each with
  its redaction region counts and detected items (`category`, `confidenceBand`,
  `seatAreaHint`, `boundingBox`, `alreadyThere`), and the claim, case, audit timeline and
  alert. Raw scores are not included.
