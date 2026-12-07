# Phase 4: Student A, Safe Results UI

## Scope

- **Primary:** the Results screen (`/results/`). For each upload it shows the item category, confidence band and seat-area hint, without exposing raw private imagery.
- **Support:** visible explanations for no-item, low-confidence, sensitive and privacy-blocked results.

## What is built

- `web/results.html`, `web/js/results.js` and `web/css/pages/results.css`: list, summary stats, filters, a pipeline tracker (upload → redact → detect → result), outcome card, evidence fields, seat map and case history.
- `web/js/evidence-view.js`: every safety decision and all visible wording, as pure functions.
- `web/results-test.js`: checks blocked, no-item, low-confidence, sensitive, pending and invalid records.
- `web/js/evidence-fixtures.js`: sample records for the four checkpoint outcomes, plus a sensitive item.
- The proposed API shape for Student C is in [`docs/phase-4-evidence-contract.md`](../docs/phase-4-evidence-contract.md).

## Visible wording (for review by B and C)

| Outcome | Title | Explanation | Next step |
| --- | --- | --- | --- |
| Item found | "{Category} detected" | "A black bag was detected near the rear right seat. A redacted crop is ready for the driver alert." | The driver can be alerted with the redacted crop and seat hint. |
| Low confidence | "Possible item — not confident" | "The detector may have found {item} near the {seat}, but its confidence isn’t high. Results below high confidence never alert a driver on their own." | Ask the passenger a clarifying question, or review the case manually. |
| Sensitive | "Sensitive item — {category}" | "…{Category} is a sensitive category, so a person always reviews it before any next step." | Operations reviews this case before a driver is contacted. |
| No item | "No item found in this photo" | "The detector checked the redacted photo and didn’t find an item it recognises. We don’t guess, so no driver alert was sent." | Ask the passenger for another photo or a clearer description, or check with the driver. |
| Privacy blocked | "Case blocked — privacy check failed" | "We couldn’t confirm that private details in this photo were masked, so the photo was discarded and detection didn’t run. Nothing from it was stored." | Ask for a new photo. |
| Incomplete | "This result can’t be shown" | "Some evidence is missing or unexpected, so we’re not showing a result rather than guessing." | Check the pipeline and process the upload again. |

## Waiting on

- **Student C:** the evidence endpoint. To switch from samples to live data, replace `loadRecords()` in `web/js/results.js` with a fetch of that endpoint.
- **Student B:** confidence-band thresholds (applied by the API) and the approved description schema.

## Friday checkpoint

Open `/results/` and select `CASE-4001` (visible item), `CASE-4003` (no item) and `CASE-4004` (privacy blocked). These run on sample data until C's pipeline is connected.
