# Matching Rule Matrix

Phase 7 checkpoint contract for Person A (operations review), Person B (evaluation), and Person C (matching and routing). Thresholds and live API details are proposed for integration. The checkpoint uses synthetic cases.

A passenger claim and a found-item evidence record are separate inputs. Compare eligible evidence for the same trip and retain both source references in the internal audit. Use the existing [case states](case-states.md) and [evidence boundary](phase-4-evidence-contract.md).

## Routing precedence

Evaluate from top to bottom. Scores range from 0 to 1. Use `0 ≤ T_LOW < T_HIGH ≤ 1`. Person B evaluates the boundaries and Person C owns the deployed values. Checkpoint fixtures use `T_LOW = 0.55` and `T_HIGH = 0.85`.

| Priority | Condition | Route |
| --- | --- | --- |
| 1 | Sensitive category or either source flags sensitivity | `MANUAL_REVIEW_REQUIRED` with reason `sensitive_item` |
| 2 | Ownership or handover verification is requested | `MANUAL_REVIEW_REQUIRED` with reason `handover_verification_required` |
| 3 | One or more contradictory comparison attributes, tied candidates with incompatible evidence, or already flagged low-confidence edge case | `MANUAL_REVIEW_REQUIRED` with the applicable conflict or low-confidence reason |
| 4 | Claim is incomplete or `T_LOW ≤ score < T_HIGH` | `NEEDS_CLARIFICATION`. Identify which safe detail would help. |
| 5 | `score ≥ T_HIGH`, complete claim, and zero critical conflicts | `CANDIDATE_MATCHED`. Present the candidate and supporting evidence to operations. |
| 6 | `score < T_LOW` or no eligible evidence to score | `MANUAL_REVIEW_REQUIRED`. Record low confidence or missing evidence for review. |

Apply hard overrides before score-based routing and retain relevant conflicts in the explanation even when sensitivity takes precedence. Treat unknown attributes as missing signals. Critical conflicts include incompatible item categories, contradictory distinctive characteristics, and incompatible trip context.

Mandatory human review covers the current sensitive vocabulary (`phone`, `wallet`, `passport_or_id`, `card`, `medication`, `jewelry_or_valuable`) plus `keys`. Normalize `passport` and `government_id` to `passport_or_id`, and `medical_device` to `medication`.

## Decisions and transitions

| Reviewer action | Result | Mapping to existing case vocabulary | Audit event |
| --- | --- | --- | --- |
| `ACCEPT_CANDIDATE` | `CANDIDATE_CONFIRMED` | `matched` | `candidate_matched` |
| `REQUEST_CLARIFICATION` | `NEEDS_CLARIFICATION` | `clarification_needed` | `clarification_requested` |
| `CLOSE_CASE` | `CLOSED` | `closed` | `case_closed` |

The review projection uses `CANDIDATE_MATCHED` for a proposed match and `CANDIDATE_CONFIRMED` for an operator-confirmed match. Both map to `matched`; the operator decision in the audit distinguishes them. `MANUAL_REVIEW_REQUIRED` maps to `manual_review`.

Every decision requires an operations actor and a nonblank note. The checkpoint accepts synthetic notes and stores them as entered, after trimming. The live workflow must validate notes for safe handling and send the requested clarification through the passenger channel. Closure records the reason and makes the case read-only. The demo allows confirmed cases to be closed or returned to clarification and allows cases awaiting clarification to be closed. These are proposed Phase 7 transitions for live integration. Repeating acceptance for an already confirmed case is invalid.

Sensitive cases and cases marked for handover require `handoverVerified: true` before acceptance. This records the operator's explicit attestation that they verified ownership and handover eligibility. An acceptance confirms a candidate and, where applicable, the attestation. Physical release is a separate operations step. Any later request to advance an ordinary confirmed candidate to handover must return to mandatory human review with the handover flag set.

## Evidence and privacy

- Send only comparison attributes such as category, color, size, non-identifying exterior features, and coarse seat area or trip alignment. Include safe location context when available and set `foundAt` to null when there is no timestamp.
- Omit the original values for passports and other IDs, full names, addresses, birth dates, card numbers, prescriptions, diagnoses, and raw passenger contact details. Send redaction labels such as “Passport number” and show `[REDACTED — SENSITIVE]` for each. Exclude original photos, raw claim text, document faces and machine-readable zones, screen content, and unredacted evidence URLs.
- Apply the same privacy boundary to explanations, conflicts, notes, audit metadata, and API errors shown to operators. The live service must project evidence and enforce note handling before persisting or returning review data.
- The live service must authenticate the operations actor, authorize case access, enforce current-state transitions and attestation, and update status and audit together. The checkpoint uses a labeled demo actor and tab-session storage.

## Frontend adapter contract

The review UI uses `listCases()` and `submitDecision(caseId, payload)`. A case includes the review status and reason, privacy-safe evidence, score explanation, timestamps, and decision history. A decision contains `action`, `note`, `handoverVerified`, and `reviewerId`. The live adapter should return the updated case with its audit entry and derive the authoritative actor from authentication. Review transport URLs and response handling belong in the adapter. The page selects its adapter in `web/js/operations-review.js`.

| Checkpoint | Initial review status | Expected operator action |
| --- | --- | --- |
| Strong backpack match | `CANDIDATE_MATCHED` | Accept with a note |
| Ambiguous headphones claim | `NEEDS_CLARIFICATION` | Request a safe identifying detail with a note |
| Passport match | `MANUAL_REVIEW_REQUIRED` | Verify ownership and handover eligibility, then accept with a note |

## Person B checkpoint evaluation

The local reference matcher uses `T_LOW = 0.55` and `T_HIGH = 0.85`. It scores exact agreement on category (25 points), item type (15), colour (20), brand (20), trip (10), size (5), and seat area (5). Missing values earn zero. Distinctive marks can trigger a conflict without contributing points.

A score below `T_LOW` yields the evaluation pair outcome `NO_MATCH`. Incompatible item types, categories, or trips also exclude a pair. The case-level workflow above still sends cases with no eligible evidence or low confidence to human review. Sensitive items and ownership or handover verification always require human review, regardless of score. An otherwise eligible pair with conflicting colour, brand, or distinctive mark also goes to human review.

| Metric | Result on 26 synthetic pairs |
| --- | --- |
| False match rate | 0.0% (0/16 clear mismatches, sensitive items, and conflicts advanced automatically) |
| Missed match rate | 0.0% (0/5 clear matches failed to advance) |
| Escalation accuracy | 100.0% (11/11 sensitive or conflicting pairs routed to human review or clarification) |
| Exact route accuracy | 100.0% (26/26) |
| Evidence grounding | 26/26 explanations passed |

The sweep evaluated 12 combinations of low thresholds (0.50, 0.55, 0.60) and high thresholds (0.80, 0.85, 0.90, 0.95). At a high threshold of 0.85, the low threshold of 0.50 sent a clear mismatch to clarification and 0.60 sent the weakest uncertain claim to `NO_MATCH`. With the low threshold at 0.55, a high threshold of 0.80 advanced one uncertain claim and 0.95 missed one clear match. The high thresholds of 0.85 and 0.90 tied across all four routing metrics, so the evaluation retained the checkpoint value of 0.85. Exact route accuracy captures uncertain claims, which are outside the false match denominator.

These results describe the reference matcher on the synthetic calibration dataset. Person C owns the deployed thresholds and routing integration.

Run from the repository root with Node.js 22.18 or newer.

```sh
node eval/run_eval.ts
node eval/run_eval.ts --sweep
node eval/check_demo.ts
```
