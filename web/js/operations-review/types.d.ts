export type ReviewStatus =
  | "CANDIDATE_MATCHED"
  | "CANDIDATE_CONFIRMED"
  | "NEEDS_CLARIFICATION"
  | "MANUAL_REVIEW_REQUIRED"
  | "CLOSED";

export type ReviewerAction = "ACCEPT_CANDIDATE" | "REQUEST_CLARIFICATION" | "CLOSE_CASE";

export interface PrivacySafeEvidenceSummary {
  readonly comparisons: readonly {
    readonly label: string;
    readonly claim: string;
    readonly found: string;
  }[];
  readonly redactedFields: readonly string[];
  readonly foundAt: string | null;
  readonly foundContext: string;
}

export interface MatchExplanation {
  readonly score: number | null;
  readonly summaryReason: string;
  readonly attributeBreakdown: readonly {
    readonly label: string;
    readonly signal: "Aligned" | "Missing" | "Conflict";
  }[];
  readonly conflicts: readonly string[];
}

export interface ReviewerDecisionPayload {
  readonly action: ReviewerAction;
  readonly note: string;
  readonly handoverVerified: boolean;
  readonly reviewerId: string;
}

export interface AuditLogEntry {
  readonly actor: string;
  readonly action: ReviewerAction;
  readonly note: string;
  readonly handoverVerified: boolean;
  readonly timestamp: string;
  readonly status: ReviewStatus;
}

export interface ReviewCase {
  readonly id: string;
  readonly tripId: string;
  readonly itemCategory: string;
  readonly itemCategoryLabel: string;
  readonly itemLabel: string;
  readonly status: ReviewStatus;
  readonly escalationReason: string | null;
  readonly isSensitive: boolean;
  readonly requiresHandoverVerification: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly evidence: PrivacySafeEvidenceSummary;
  readonly explanation: MatchExplanation;
  readonly audit: readonly AuditLogEntry[];
}

export interface ReviewApi {
  listCases(): Promise<readonly ReviewCase[]>;
  submitDecision(id: string, payload: ReviewerDecisionPayload): Promise<ReviewCase>;
}
