"use strict";

const { callOllama } = require("./ollama-llm-client");

/** @typedef {{type: "text", text: string} | {type: "image", source: {type: "base64", media_type: string, data: string}}} ModelInput */
/** @typedef {{system: string, content: ModelInput[], toolName: string, inputSchema: object, maxTokens?: number}} StructuredRequest */
/** @typedef {{status: "ok", data: unknown, model: string} | {status: "failed", reason: string}} StructuredResult */
/** @typedef {(request: StructuredRequest) => Promise<StructuredResult>} CallStructured */

const sharedOpenAIModel = () => process.env.OPENAI_MODEL || "gpt-4.1-mini";

/** @param {string} provider @param {StructuredRequest} request @param {string} openAIModel @returns {Promise<StructuredResult>} */
const callProvider = async (provider, request, openAIModel) => {
  switch (provider) {
    case "ollama": return callOllama(request);
    // Keep the optional OpenAI SDK out of the server's startup path when Ollama is selected.
    case "openai": return require("./openai-llm-client").callOpenAI(request, openAIModel);
    default: return { status: "failed", reason: "llm_not_configured" };
  }
};

/** @type {CallStructured} */
const callClaimModel = (request) => callProvider(process.env.CLAIM_LLM_PROVIDER || process.env.LLM_PROVIDER || "ollama", request, process.env.CLAIM_OPENAI_MODEL || sharedOpenAIModel());

/** @type {CallStructured} */
const callEvidenceModel = (request) => callProvider(process.env.EVIDENCE_LLM_PROVIDER || process.env.LLM_PROVIDER || "ollama", request, sharedOpenAIModel());

module.exports = { callClaimModel, callEvidenceModel };
