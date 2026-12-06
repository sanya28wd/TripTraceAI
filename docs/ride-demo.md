# Ride demo

The ride demo (`/ride/`) plays one taxi ride against the real API, the privacy gateway and the trained detector:

1. **Start ride.** `POST /v1/rides` creates a trip and returns its Trip ID.
2. **Before-ride photo.** `POST /v1/rides/{tripId}/photos/before` (raw JPEG or PNG body). The photo is redacted first. The detector then runs on the redacted copy, and only that copy is stored. Items seen now belong to the cab or the driver.
3. **Ride.**
4. **After-ride photo.** `POST /v1/rides/{tripId}/photos/after`. The photo is redacted and checked in the same way, then compared with the before photo. An item counts as already in the cab when the before photo has one in the same place: the same category with box overlap (IoU) of at least 0.3, or any category with IoU of at least 0.6. The camera does not move, so the boxes can be compared. Anything else is **left behind**.
   - **Nothing left behind:** no case is opened.
   - **Something left behind:** a detection case is opened in `detected`, with the redacted after photo and the lead item's result. **Nobody is alerted yet.** Redacted crops are stored only for items that a driver could be shown (high confidence and not sensitive).
5. **Passenger report.** `POST /v1/rides/claims` with `{tripId, category, description}`. The passenger gets a status message only, never the photos.
6. **Driver or operations.**

| After photo | Report | Result | Manual-review reason |
| --- | --- | --- | --- |
| A left-behind item of the reported category: high confidence, not sensitive | any | `detected` → `driver_alerted`. The alert carries the redacted crop and appears in the driver inbox (`/v1/driver/alerts`). | — |
| A left-behind item of the reported category: sensitive (phone, wallet, ID, card, medication, valuables) | any | `detected` → `manual_review`, no alert | `sensitive_item_detected` |
| A left-behind item of the reported category: medium or low confidence | any | `detected` → `manual_review`, no alert | `low_confidence_detection` |
| Left-behind items, none of the reported category | any | `detected` → `manual_review`, no alert | `claim_does_not_match_detection` |
| Nothing left behind | any | New passenger-claim case: `claim_submitted` → `manual_review` | `claim_without_detection` |

The driver then acts on the alert as usual: `secure`, `no_item` or `ask_operations`.

`GET /v1/rides/{tripId}` returns the whole ride for the demo page. This is an operations view: it includes boxes and confidence bands but no raw scores. `GET /v1/rides/{tripId}/photos/{before|after}` serves the redacted photos.

## Running it

The ride demo needs the trained detector, so start the stack with `TRIPTRACE_MODEL_DETECTION=1` (see `detector-service/README.md`). Without the detector, every `/v1/rides` endpoint answers `503 ride_demo_unavailable`.

## Demo photos

The bundled photos in `web/assets/ride-demo/` are synthetic renders, not photos of real people or vehicles. They were made with `ml/synthetic/render_cabin_scene.py` using `ml/configs/synthetic-ride-demo.json`. That config sets a `pair` option, so each scene is rendered twice: once with the passenger's items (after the ride) and once without them (before the ride). Sometimes one item stays in both renders, standing for something of the driver's.

The page offers five rides: a backpack and a pair of sunglasses (driver alert with a crop), a phone (sensitive, so operations), the driver's bag that is in both photos (ignored, so no case), and an empty cab (no case). In the last two the passenger still reports an item, and the report goes to operations as `claim_without_detection`. `web/assets/ride-demo/README.md` lists the files.

The renders were screened with the trained detector and the clear pairs were picked for the demo. So the demo shows the system working as designed. It does not measure accuracy: the honest accuracy numbers are in `detector-service/model-card.json`. Any JPEG or PNG can be used instead through "Use your own photo"; for the comparison to work, take both photos from the same camera position.
