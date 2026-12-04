"use strict";

const { Agent, MaxTurnsExceededError, ModelBehaviorError, ModelRefusalError, Runner } = require("@openai/agents");

/** @typedef {{status: "ok", data: unknown, model: string}} LlmOk */
/** @typedef {{status: "failed", reason: string}} LlmFailed */
/**
 * @typedef {object} StructuredRequest
 * @property {string} system
 * @property {object[]} content
 * @property {string} toolName
 * @property {object} inputSchema
 * @property {number} [maxTokens]
 */
/** @typedef {(request: StructuredRequest) => Promise<LlmOk | LlmFailed>} CallStructured */

const runner = new Runner({ tracingDisabled: true });

/** @type {CallStructured} */
const callStructured = async ({ system, content, toolName, inputSchema, maxTokens = 400 }) => {
  if (!process.env.OPENAI_API_KEY) return { status: "failed", reason: "llm_not_configured" };
  const model = process.env.OPENAI_MODEL || "gpt-4.1-mini";
  const timeoutMs = Number(process.env.LLM_TIMEOUT_MS || 30000);
  const agent = new Agent({
    name: toolName,
    instructions: system,
    model,
    modelSettings: { maxTokens, store: false },
    outputType: { type: "json_schema", name: toolName, strict: true, schema: inputSchema },
  });
  const message = content.map((item) => {
    if (item.type === "text") return { type: "input_text", text: item.text };
    if (item.type === "image" && item.source?.type === "base64") {
      return { type: "input_image", image: `data:${item.source.media_type};base64,${item.source.data}` };
    }
    throw new TypeError("Unsupported model input content");
  });
  try {
    const result = await runner.run(agent, [{ role: "user", content: message }], {
      maxTurns: 1,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const actualModel = result.rawResponses.at(-1)?.providerData?.model;
    if (result.finalOutput === undefined || result.finalOutput === null || typeof actualModel !== "string") {
      return { status: "failed", reason: "llm_bad_response" };
    }
    return { status: "ok", data: result.finalOutput, model: actualModel };
  } catch (error) {
    const status = typeof error?.status === "number" ? error.status : undefined;
    console.warn("OpenAI agent request failed", { model, errorType: error?.name, status });
    if (error instanceof MaxTurnsExceededError || error instanceof ModelBehaviorError || error instanceof ModelRefusalError || error instanceof SyntaxError) {
      return { status: "failed", reason: "llm_bad_response" };
    }
    return { status: "failed", reason: status && status < 500 && status !== 429 ? "llm_rejected" : "llm_unavailable" };
  }
};

module.exports = { callStructured };
