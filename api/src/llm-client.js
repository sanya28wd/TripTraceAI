"use strict";

const { callOllama } = require("./ollama-llm-client");
const { callOpenAI } = require("./openai-llm-client");

/** @typedef {{type: "text", text: string} | {type: "image", source: {type: "base64", media_type: string, data: string}}} ModelInput */
/** @typedef {{system: string, content: ModelInput[], toolName: string, inputSchema: object, maxTokens?: number}} StructuredRequest */
/** @typedef {{status: "ok", data: unknown, model: string} | {status: "failed", reason: string}} StructuredResult */
/** @typedef {(request: StructuredRequest) => Promise<StructuredResult>} CallStructured */

/** @type {CallStructured} */
const callStructured = async (request) => {
  const provider = process.env.LLM_PROVIDER || "ollama";
  switch (provider) {
    case "ollama": return callOllama(request);
    case "openai": return callOpenAI(request);
    default: return { status: "failed", reason: "llm_not_configured" };
  }
};

module.exports = { callStructured };
