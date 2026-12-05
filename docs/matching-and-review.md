# Matching and manual review (Phase 7)

Rules version `match-rules-2026-12-05.1`. Draft for A, B and C to agree. A score never proves ownership.

## Score
| Field | Weight |
| --- | --- |
| category | 0.50 |
| colour | 0.25 |
| seatAreaHint | 0.15 |
| sizeHint | 0.10 |

Each field is `match` (earns its weight), `conflict` (0) or `unknown` (0, not a conflict).
`other_unclassified`, `unknown` and `null` count as unknown. Alert threshold: 0.75.

## Rule matrix (first rule that applies wins)
| # | Condition | Action | Reason |
| --- | --- | --- | --- |
| 1 | Privacy failed and no usable evidence | manual_review | privacy_blocked |
| 2 | Claim or best item is sensitive | manual_review | sensitive_item |
| 3 | No detected item | manual_review | claim_without_detection |
| 4 | Claim confidence low or category unclassified | ask_clarification | unclear_claim |
| 5 | Category or colour conflicts | manual_review | conflicting_details |
| 6 | Item already under review | manual_review | evidence_under_review |
| 7 | Another claim points to the item | manual_review | competing_claims |
| 8 | Evidence confidence low | manual_review | low_evidence_confidence |
| 9 | Second item scores >= 0.50 and within 0.10 | ask_clarification | ambiguous_candidates |
| 10 | Seat area or size conflicts | ask_clarification | minor_conflict |
| 11 | Score below 0.75 | ask_clarification | insufficient_detail |
| 12 | Otherwise | alert_driver | strong_match |

After 2 questions, any further clarification becomes `manual_review` / `clarification_limit`.

## What alert_driver does
| Item case status | Effect |
| --- | --- |
| detected | Alert created, item becomes driver_alerted. Claim stays claim_submitted. |
| driver_alerted | No second alert. |
| secured | No alert. Item and claim become matched. |

After a driver action, waiting claims on that item are checked again.

## Endpoints
| Endpoint | Use |
| --- | --- |
| `POST /v1/cases/{claimCaseId}/match` | Run matching. Safe to retry. `passenger` holds the only fields a passenger screen may show. |
| `GET /v1/cases/{caseId}/match` | Stored decision and score breakdown. |
| `GET /v1/reviews` | Manual-review queue with claim, evidence, image URL and reason. |
| `POST /v1/cases/{caseId}/override` | Human decision. |

Override body: `{ "decision", "reason" (10-500 chars), "actorId", "evidenceCaseId"? }`

| decision | From | Result |
| --- | --- | --- |
| accept_match | manual_review claim; item must be secured | matched |
| alert_driver | manual_review | Item gets a driver alert; a separate claim stays in review |
| ask_clarification | manual_review claim | clarification_needed |
| close_no_match | manual_review | closed |
| close_resolved | matched | closed |

Matching, override and review endpoints are operations views. There is no authentication in the MVP.

## New names to agree (add to case-states.md)
Events: `match_decided`, `manual_override`. Review reasons: `privacy_blocked`, `conflicting_details`,
`evidence_under_review`, `competing_claims`, `low_evidence_confidence`, `clarification_limit`.

## Driver alerts
Matching and override write to the Phase 5 `driver_alerts` table; the existing inbox serves and completes them.
The table holds one row per case, so a repeat check reuses the row with a new alert ID (history is in the audit timeline).
Set `TRIPTRACE_PERSISTENT_INBOX=1` so the driver screen shows these alerts without simulated detection.
