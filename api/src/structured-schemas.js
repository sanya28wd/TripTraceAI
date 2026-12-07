"use strict";

const { categories, colours, confidenceBands, languages, seatAreaHints, sizeHints } = require("./vocabulary");

/**
 * One definition per field, used twice: it is sent to the model as the tool's input_schema, and it
 * is used here to re-check whatever comes back. The model is never trusted: every reply is validated.
 * Output is enums and booleans only. There is no free-text field, so a model cannot copy a name,
 * document number or screen text into the result.
 */
const fieldSchemas = Object.freeze({
  category: { type: "string", enum: [...categories] },
  colour: { type: "string", enum: [...colours] },
  sizeHint: { type: ["string", "null"], enum: [...sizeHints, null] },
  seatAreaHint: { type: "string", enum: [...seatAreaHints] },
  language: { type: "string", enum: [...languages] },
  sensitive: { type: "boolean" },
  noItem: { type: "boolean" },
  confidenceBand: { type: "string", enum: [...confidenceBands] },
  conflictField: { type: ["string", "null"], enum: ["category", "colour", "seatAreaHint", "sizeHint", null] },
});

const claimFieldNames = Object.freeze(["category", "colour", "sizeHint", "seatAreaHint", "language", "sensitive", "confidenceBand"]);
const claimExtractionFields = Object.freeze([...claimFieldNames, "conflictField"]);
const evidenceFieldNames = Object.freeze(["category", "colour", "sizeHint", "seatAreaHint", "sensitive", "noItem", "confidenceBand"]);

/** @param {readonly string[]} names @returns {object} JSON Schema for a tool input */
const buildInputSchema = (names) => ({
  type: "object",
  additionalProperties: false,
  required: [...names],
  properties: Object.fromEntries(names.map((name) => [name, fieldSchemas[name]])),
});

/**
 * Exact-shape check: a plain object with exactly these keys, each holding an allowed value.
 * Extra keys, missing keys, wrong types and out-of-vocabulary values all fail.
 * @param {readonly string[]} names
 * @param {unknown} value
 * @returns {{ok: true, value: Record<string, any>} | {ok: false, reason: string}}
 */
const validateStrict = (names, value) => {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return { ok: false, reason: "not_an_object" };
  const keys = Object.keys(value);
  const extra = keys.find((key) => !names.includes(key));
  if (extra !== undefined) return { ok: false, reason: "unexpected_field" };
  for (const name of names) {
    if (!Object.hasOwn(value, name)) return { ok: false, reason: `missing_field:${name}` };
    const schema = fieldSchemas[name];
    const candidate = /** @type {Record<string, unknown>} */ (value)[name];
    const allowed = schema.type === "boolean" ? typeof candidate === "boolean" : schema.enum.includes(candidate);
    if (!allowed) return { ok: false, reason: `invalid_field:${name}` };
  }
  return { ok: true, value: /** @type {Record<string, any>} */ (value) };
};

module.exports = { buildInputSchema, claimExtractionFields, claimFieldNames, evidenceFieldNames, validateStrict };
