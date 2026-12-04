/** @type {readonly import("./types.js").ReviewCase[]} */
export const checkpointCases = [
  {
    id: "CASE-7001", tripId: "TRIP-7001", itemCategory: "bag", itemCategoryLabel: "Bag", itemLabel: "Black backpack",
    status: "CANDIDATE_MATCHED", escalationReason: null, isSensitive: false, requiresHandoverVerification: false,
    createdAt: "2026-12-04T06:05:00Z", updatedAt: "2026-12-04T06:05:00Z",
    evidence: {
      comparisons: [
        { label: "Category", claim: "Backpack", found: "Backpack" },
        { label: "Color", claim: "Black", found: "Black" },
        { label: "Distinctive feature", claim: "Orange zipper pull", found: "Orange zipper pull" },
        { label: "Seat area", claim: "Rear right seat", found: "Rear right seat" },
      ],
      redactedFields: [],
      foundAt: "2026-12-04T06:00:00Z", foundContext: "Rear right seat after trip end",
    },
    explanation: {
      score: 0.94, summaryReason: "The item category, color, zipper pull, and seat area agree with the claim.",
      attributeBreakdown: [
        { label: "Category", signal: "Aligned" }, { label: "Color", signal: "Aligned" },
        { label: "Distinctive feature", signal: "Aligned" }, { label: "Trip alignment", signal: "Aligned" },
      ],
      conflicts: [],
    },
    audit: [],
  },
  {
    id: "CASE-7002", tripId: "TRIP-7002", itemCategory: "electronics_small", itemCategoryLabel: "Small electronics", itemLabel: "Headphones",
    status: "NEEDS_CLARIFICATION", escalationReason: "Ask the passenger for the color or a recognizable exterior feature.",
    isSensitive: false, requiresHandoverVerification: false,
    createdAt: "2026-12-04T06:30:00Z", updatedAt: "2026-12-04T06:30:00Z",
    evidence: {
      comparisons: [
        { label: "Category", claim: "Headphones", found: "Headphones" },
        { label: "Color", claim: "Unspecified", found: "Gray" },
        { label: "Distinctive feature", claim: "Unspecified", found: "Folding headband" },
        { label: "Seat area", claim: "Unspecified", found: "Rear footwell" },
      ],
      redactedFields: ["Passenger contact details"],
      foundAt: "2026-12-04T06:25:00Z", foundContext: "Rear footwell after trip end",
    },
    explanation: {
      score: 0.61, summaryReason: "The category and trip align. The claim is missing details that could identify this pair.",
      attributeBreakdown: [
        { label: "Category", signal: "Aligned" }, { label: "Color", signal: "Missing" },
        { label: "Distinctive feature", signal: "Missing" }, { label: "Trip alignment", signal: "Aligned" },
      ],
      conflicts: [],
    },
    audit: [],
  },
  {
    id: "CASE-7003", tripId: "TRIP-7003", itemCategory: "passport_or_id", itemCategoryLabel: "Passport or ID", itemLabel: "Passport",
    status: "MANUAL_REVIEW_REQUIRED", escalationReason: "A passport is a sensitive item. Verify ownership and handover eligibility before accepting.",
    isSensitive: true, requiresHandoverVerification: true,
    createdAt: "2026-12-04T07:00:00Z", updatedAt: "2026-12-04T07:00:00Z",
    evidence: {
      comparisons: [
        { label: "Category", claim: "Passport", found: "Passport" },
        { label: "Color", claim: "Dark blue cover", found: "Dark blue cover" },
        { label: "Distinctive feature", claim: "Clear sleeve", found: "Clear sleeve" },
        { label: "Seat area", claim: "Seatback pocket", found: "Seatback pocket" },
      ],
      redactedFields: ["Passport number", "Holder name and date of birth", "Passenger contact details"],
      foundAt: "2026-12-04T06:53:00Z", foundContext: "Seatback pocket after trip end",
    },
    explanation: {
      score: 0.97, summaryReason: "The cover, sleeve, and trip context agree. A passport always requires human review.",
      attributeBreakdown: [
        { label: "Category", signal: "Aligned" }, { label: "Color", signal: "Aligned" },
        { label: "Distinctive feature", signal: "Aligned" }, { label: "Trip alignment", signal: "Aligned" },
      ],
      conflicts: [],
    },
    audit: [],
  },
];
