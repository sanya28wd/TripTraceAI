"use strict";

/**
 * Single source of truth for the controlled values the VLM and LLM may return.
 * Mirrors docs/item-taxonomy.md and docs/attribute-vocabulary.md. If those files change, change this one.
 */

const categories = Object.freeze([
  "phone", "bag", "wallet", "passport_or_id", "card", "medication", "electronics_small",
  "electronics_large", "clothing_accessory", "keys", "toy_or_child_item", "document_paper",
  "jewelry_or_valuable", "other_unclassified",
]);

// Taxonomy "Sensitive? = Yes". Sensitive categories can never auto-resolve.
const sensitiveCategories = Object.freeze(new Set([
  "phone", "wallet", "passport_or_id", "card", "medication", "jewelry_or_valuable",
]));

const colours = Object.freeze(["black", "white", "grey", "brown", "blue", "red", "green", "yellow", "multicolour", "unknown"]);
// The shared vocabulary has no "unknown" size, so null means "cannot tell".
const sizeHints = Object.freeze(["small", "medium", "large"]);
const seatAreaHints = Object.freeze(["left_seat", "right_seat", "middle_seat", "floor", "seatback_pocket", "unknown"]);
const languages = Object.freeze(["en", "ar"]);
const confidenceBands = Object.freeze(["high", "medium", "low"]);

/** One line per category, used inside prompts so the model picks from the taxonomy, not from its own ideas. */
const categoryGuide = Object.freeze({
  phone: "smartphone or basic phone",
  bag: "backpack, handbag, tote, laptop bag",
  wallet: "wallet, cardholder, purse",
  passport_or_id: "passport, national ID, driving licence",
  card: "a card of unspecified type (bank, student, access card)",
  medication: "pill bottle, inhaler, medical device",
  electronics_small: "earbuds, charger, power bank, smartwatch",
  electronics_large: "laptop, tablet, camera",
  clothing_accessory: "jacket, scarf, hat, glasses, umbrella",
  keys: "keys, key fob",
  toy_or_child_item: "toy, child's bottle, stroller item",
  document_paper: "receipt, printed ticket, non-ID paperwork",
  jewelry_or_valuable: "watch, jewellery, small valuable item",
  other_unclassified: "anything that fits no other category, or when the item is unclear. Never invent a category.",
});

/** @param {string} category @returns {boolean} */
const isSensitiveCategory = (category) => sensitiveCategories.has(category);

/** The model can only RAISE sensitivity. A sensitive category is always sensitive, whatever the model says.
 * @param {{category: string, sensitive: boolean}} item @returns {boolean} */
const resolveSensitive = ({ category, sensitive }) => sensitive === true || isSensitiveCategory(category);

/** @param {string} text @returns {number} share of letters that are Arabic script, 0 to 1 */
const arabicShare = (text) => {
  const letters = text.match(/\p{L}/gu) ?? [];
  if (letters.length === 0) return 0;
  return (text.match(/\p{Script=Arabic}/gu) ?? []).length / letters.length;
};

/** Cheap script check that overrides a model answer only when the script is unambiguous.
 * @param {"en"|"ar"} modelLanguage @param {string} text @returns {"en"|"ar"} */
const resolveLanguage = (modelLanguage, text) => {
  const share = arabicShare(text);
  if (share > 0.5) return "ar";
  if (share < 0.1) return "en";
  return modelLanguage;
};

/**
 * Suggested next step. This is a hint for the rule engine, never a decision, and it changes no case state.
 * Order matters: sensitive items always go to a person (docs/case-states.md).
 * @param {{noItem?: boolean, sensitive: boolean, confidenceBand: string}} item
 * @returns {"no_item"|"manual_review"|"clarification"|"continue"}
 */
const routingHint = ({ noItem = false, sensitive, confidenceBand }) => {
  if (noItem) return "no_item";
  if (sensitive) return "manual_review";
  if (confidenceBand === "low") return "clarification";
  return "continue";
};

module.exports = {
  categories, categoryGuide, colours, confidenceBands, isSensitiveCategory, languages, resolveLanguage,
  resolveSensitive, routingHint, seatAreaHints, sensitiveCategories, sizeHints,
};
