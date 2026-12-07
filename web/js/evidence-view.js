"use strict";

/*
 * Turns one evidence record (docs/phase-4-evidence-contract.md) into what the Results screen shows.
 * Pure functions with no DOM access, so they run in the browser and in Node tests.
 *
 * Safety rules enforced here, not in the page:
 * 1. Redaction not "passed" → nothing from the image is shown and no item fields are returned.
 * 2. Only `crop.url` (a redacted crop) can be displayed. There is no path to an original image.
 * 3. The confidence band comes from the API. Raw scores are never shown or turned into bands here.
 * 4. Anything incomplete or unexpected becomes an explicit "invalid" result — never a guessed item.
 */
(() => {
  // From data/labels/item-taxonomy.md.
  const CATEGORIES = {
    phone: "Phone",
    bag: "Bag",
    wallet: "Wallet",
    passport_or_id: "Passport / ID",
    card: "Card",
    medication: "Medication",
    electronics_small: "Small electronics",
    electronics_large: "Large electronics",
    clothing_accessory: "Clothing / accessory",
    keys: "Keys",
    toy_or_child_item: "Toy / child item",
    document_paper: "Paper document",
    jewelry_or_valuable: "Jewelry / valuable",
    other_unclassified: "Other / unclassified",
  };

  // How each category reads inside a sentence, and whether it takes "a"/"an".
  const PHRASES = {
    phone: ["phone", true],
    bag: ["bag", true],
    wallet: ["wallet", true],
    passport_or_id: ["passport or ID", true],
    card: ["card", true],
    medication: ["medication", false],
    electronics_small: ["small electronics", false],
    electronics_large: ["large electronics", false],
    clothing_accessory: ["clothing accessory", true],
    keys: ["keys", false],
    toy_or_child_item: ["toy or child item", true],
    document_paper: ["paper document", true],
    jewelry_or_valuable: ["jewelry or valuable", false],
    other_unclassified: ["unclassified item", true],
  };

  /** "a black bag", "an unclassified item", "small electronics" */
  const nounPhrase = (item) => {
    const [noun, countable] = PHRASES[item.category];
    const words = item.colour ? `${item.colour} ${noun}` : noun;
    if (!countable) return words;
    return `${/^[aeiou]/i.test(words) ? "an" : "a"} ${words}`;
  };

  const capitalise = (text) => text.charAt(0).toUpperCase() + text.slice(1);

  const SENSITIVE = new Set(["phone", "wallet", "passport_or_id", "card", "medication", "jewelry_or_valuable"]);

  // From data/labels/attribute-vocabulary.md (confidence_band).
  const BANDS = {
    high: { label: "High", tone: "ok", description: "The detector is confident about this item." },
    medium: { label: "Medium", tone: "warn", description: "Likely correct, but worth a quick check." },
    low: { label: "Low", tone: "danger", description: "The detector isn’t sure. Treat this as a lead, not a finding." },
  };

  const SEAT_LABELS = {
    left_seat: "rear left seat",
    right_seat: "rear right seat",
    middle_seat: "rear middle seat",
    rear_seat: "rear seat",
    floor: "rear floor",
    seatback_pocket: "seatback pocket",
    unknown: "an unknown seat area",
  };

  const MASK_LABELS = { faces: ["face", "faces"], licensePlates: ["licence plate", "licence plates"], screens: ["screen", "screens"], documents: ["document", "documents"] };

  const STEPS = ["upload", "redact", "detect", "result"];
  const pipeline = (states) => STEPS.map((step, index) => ({ step, state: states[index] }));

  const categoryLabel = (id) => Object.hasOwn(CATEGORIES, id) ? CATEGORIES[id] : null;
  const lower = (text) => text.charAt(0).toLowerCase() + text.slice(1);

  const describeMasks = (maskedRegions) => {
    if (maskedRegions === null || maskedRegions === undefined) return "Not confirmed";
    const parts = Object.entries(MASK_LABELS)
      .map(([key, [one, many]]) => {
        const count = Number(maskedRegions[key] ?? 0);
        return count > 0 ? `${count} ${count === 1 ? one : many}` : null;
      })
      .filter(Boolean);
    return parts.length === 0 ? "Nothing needed masking" : `${parts.join(", ")} masked`;
  };

  const invalid = (record, reason) => ({
    caseId: record?.caseId ?? "Unknown case",
    tripId: record?.tripId ?? "Unknown trip",
    outcome: "invalid",
    tone: "danger",
    chip: "Incomplete",
    icon: "alert",
    title: "This result can’t be shown",
    explanation: "Some evidence is missing or unexpected, so we’re not showing a result rather than guessing.",
    nextStep: "Check the pipeline for this upload and process it again.",
    reason,
    items: [],
    pipeline: pipeline(["done", "pending", "pending", "failed"]),
  });

  /** @param {object} item @returns {object|null} a display item, or null when the item is not safe to show */
  const viewItem = (item) => {
    const label = categoryLabel(item?.category);
    if (label === null || !Object.hasOwn(BANDS, item?.confidenceBand)) return null;
    const band = BANDS[item.confidenceBand];
    const seatAreaHint = Object.hasOwn(SEAT_LABELS, item.seatAreaHint) ? item.seatAreaHint : "unknown";
    const crop = item.crop && typeof item.crop.url === "string" && item.crop.url.length > 0
      ? { url: item.crop.url, alt: item.crop.alt || `Redacted crop of a ${lower(label)}` }
      : null;
    return {
      category: item.category,
      categoryLabel: label,
      colour: item.colour && item.colour !== "unknown" ? item.colour : null,
      seatAreaHint,
      seatLabel: SEAT_LABELS[seatAreaHint],
      band: item.confidenceBand,
      bandLabel: band.label,
      bandTone: band.tone,
      bandDescription: band.description,
      sensitive: SENSITIVE.has(item.category),
      crop,
    };
  };

  /** @param {object} record one evidence record @returns {object} the view model */
  const buildResultView = (record) => {
    if (record === null || typeof record !== "object" || typeof record.caseId !== "string") return invalid(record, "missing_case");
    const base = {
      caseId: record.caseId,
      tripId: record.tripId,
      uploadedAt: record.uploadedAt,
      redactionSummary: describeMasks(record.redaction?.maskedRegions),
      modelVersion: record.detection?.modelVersion ?? null,
      evidenceImage: record.evidenceImage ?? null,
      timeline: Array.isArray(record.auditTimeline) ? record.auditTimeline : [],
    };
    const redaction = record.redaction?.status;

    if (redaction === "failed") {
      return {
        ...base,
        outcome: "blocked",
        tone: "danger",
        chip: "Privacy blocked",
        icon: "shield-alert",
        title: "Case blocked — privacy check failed",
        explanation: "We couldn’t confirm that private details in this photo were masked, so the photo was discarded and detection didn’t run. Nothing from it was stored.",
        nextStep: "Ask for a new photo. This case can’t continue with the original upload.",
        redactionSummary: "Redaction could not be confirmed",
        items: [],
        pipeline: pipeline(["done", "failed", "skipped", "failed"]),
      };
    }

    if (redaction !== "passed") {
      return {
        ...base,
        outcome: "pending",
        tone: "info",
        chip: "Checking privacy",
        icon: "eye-off",
        title: "Privacy check in progress",
        explanation: "The photo is being redacted. Nothing is shown or stored until redaction passes.",
        nextStep: "No action needed. This updates when the check finishes.",
        items: [],
        pipeline: pipeline(["done", "active", "pending", "pending"]),
      };
    }

    const detection = record.detection?.status;

    if (detection === "no_item") {
      return {
        ...base,
        outcome: "no_item",
        tone: "neutral",
        chip: "No item",
        icon: "search-x",
        title: "No item found in this photo",
        explanation: "The detector checked the redacted photo and didn’t find an item it recognises. We don’t guess, so no driver alert was sent.",
        nextStep: "The case stays open. Ask the passenger for another photo or a clearer description, or check with the driver.",
        items: [],
        pipeline: pipeline(["done", "done", "done", "done"]),
      };
    }

    if (detection === "simulated") {
      const category = categoryLabel(record.detection.category);
      if (category === null) return invalid(record, "item_outside_taxonomy");
      return {
        ...base, outcome: "item", tone: "info", chip: "Simulated detection", icon: "scan",
        title: `${category} detected in the demo`,
        explanation: "The simulator recorded an item for this approved demo image.",
        nextStep: "Check the driver inbox for the recorded alert.",
        items: [], pipeline: pipeline(["done", "done", "done", "done"]),
      };
    }

    if (detection === "pending" || detection === "not_run") {
      return {
        ...base,
        outcome: "pending",
        tone: "info",
        chip: "Detecting",
        icon: "scan",
        title: detection === "not_run" ? "Awaiting evidence analysis" : "Detection in progress",
        explanation: "Redaction passed. The detector hasn’t returned a result yet.",
        nextStep: "Refresh this page after evidence analysis finishes.",
        items: [],
        pipeline: pipeline(["done", "done", "active", "pending"]),
      };
    }

    if (detection !== "item" || !Array.isArray(record.detection.items) || record.detection.items.length === 0) {
      return invalid(record, "unexpected_detection_status");
    }

    const items = record.detection.items.map(viewItem);
    if (items.some((item) => item === null)) return invalid(record, "item_outside_taxonomy_or_band");

    // Only a high-confidence item may alert a driver: medium is right less than half the time
    // (detector-service/README.md), so medium is treated like low here.
    const noneHigh = items.every((item) => item.band !== "high");
    const sensitiveItem = items.find((item) => item.sensitive);
    const anySensitive = sensitiveItem !== undefined;
    const lead = sensitiveItem ?? items[0];
    const what = nounPhrase(lead);
    const was = lead.category === "keys" ? "were" : "was";

    if (noneHigh && !anySensitive) {
      return {
        ...base,
        outcome: "low_confidence",
        tone: "warn",
        chip: "Low confidence",
        icon: "help",
        title: "Possible item — not confident",
        explanation: `The detector may have found ${what} near the ${lead.seatLabel}, but its confidence isn’t high. Results below high confidence never alert a driver on their own.`,
        nextStep: "Ask the passenger a clarifying question, or review the case manually.",
        items,
        pipeline: pipeline(["done", "done", "done", "warn"]),
      };
    }

    return {
      ...base,
      outcome: "item",
      tone: anySensitive ? "warn" : "ok",
      chip: anySensitive ? "Needs review" : "Item found",
      icon: anySensitive ? "users" : "package",
      title: anySensitive ? `Sensitive item — ${lower(lead.categoryLabel)}` : `${lead.categoryLabel} detected`,
      explanation: anySensitive
        ? `The detector flagged ${what} near the ${lead.seatLabel}. ${lead.categoryLabel} is a sensitive category, so a person reviews it before any next step.`
        : `${capitalise(what)} ${was} detected near the ${lead.seatLabel}.${lead.crop ? " A redacted crop is ready for the driver alert." : ""}`,
      nextStep: anySensitive ? "Operations reviews this case before a driver is contacted." : "The driver can be alerted with the redacted crop and seat hint.",
      items,
      pipeline: pipeline(["done", "done", "done", "done"]),
    };
  };

  const api = { buildResultView, categoryLabel, describeMasks, CATEGORIES, BANDS, SENSITIVE };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else window.TT_EVIDENCE_VIEW = api;
})();
