"use strict";

const { callOllama } = require("./ollama-llm-client");

/** @typedef {{type: "text", text: string} | {type: "image", source: {type: "base64", media_type: string, data: string}}} ModelInput */
/** @typedef {{system: string, content: ModelInput[], toolName: string, inputSchema: object, maxTokens?: number}} StructuredRequest */
/** @typedef {{status: "ok", data: unknown, model: string} | {status: "failed", reason: string}} StructuredResult */
/** @typedef {(request: StructuredRequest) => Promise<StructuredResult>} CallStructured */

/** @param {string} provider @param {StructuredRequest} request @returns {Promise<StructuredResult>} */
const callProvider = async (provider, request) => {
  switch (provider) {
    case "ollama": return callOllama(request);
    // Keep the optional OpenAI SDK out of the server's startup path when Ollama is selected.
    case "openai": return require("./openai-llm-client").callOpenAI(request);
    default: return { status: "failed", reason: "llm_not_configured" };
  }
};

/** @type {CallStructured} */
const callClaimModel = (request) => callProvider(process.env.CLAIM_LLM_PROVIDER || process.env.LLM_PROVIDER || "ollama", request);

/** @type {CallStructured} */
const callEvidenceModel = (request) => callProvider(process.env.EVIDENCE_LLM_PROVIDER || process.env.LLM_PROVIDER || "ollama", request);

module.exports = { callClaimModel, callEvidenceModel };
