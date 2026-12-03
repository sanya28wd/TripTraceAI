"use strict";

/**
 * Thin client for the Anthropic Messages API. Strict JSON comes from forcing one tool call whose
 * input_schema is our schema: the reply is a tool_use block, not prose that must be parsed.
 *
 * Like redaction-client.js it never throws. Any outage, timeout or odd reply becomes
 * {status: "failed", reason}, so callers fail closed.
 *
 * Environment:
 *   ANTHROPIC_API_KEY  required; without it every call fails with "llm_not_configured"
 *   LLM_MODEL          default "claude-sonnet-5-5" (must support images for the evidence describer)
 *   LLM_TIMEOUT_MS     default 30000
 *   LLM_BASE_URL       default "https://api.anthropic.com" (tests point this at a local server)
 */

/** @typedef {{status: "ok", data: unknown, model: string}} LlmOk */
/** @typedef {{status: "failed", reason: string}} LlmFailed */
/**
 * @typedef {object} StructuredRequest
 * @property {string} system
 * @property {object[]} content Anthropic content blocks for the single user message
 * @property {string} toolName
 * @property {string} toolDescription
 * @property {object} inputSchema
 * @property {number} [maxTokens]
 */
/** @typedef {(request: StructuredRequest) => Promise<LlmOk | LlmFailed>} CallStructured */

/** @param {string} reason @returns {LlmFailed} */
const failed = (reason) => ({ status: "failed", reason });

/** @type {CallStructured} */
const callStructured = async ({ system, content, toolName, toolDescription, inputSchema, maxTokens = 400 }) => {
  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) return failed("llm_not_configured");
  const baseUrl = process.env.LLM_BASE_URL ?? "https://api.anthropic.com";
  const model = process.env.LLM_MODEL ?? "claude-sonnet-5-5";
  const timeoutMs = Number(process.env.LLM_TIMEOUT_MS ?? 30000);

  let response;
  try {
    response = await fetch(`${baseUrl}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({
        model,
        max_tokens: maxTokens,
        system,
        messages: [{ role: "user", content }],
        tools: [{ name: toolName, description: toolDescription, input_schema: inputSchema }],
        tool_choice: { type: "tool", name: toolName },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return failed("llm_unavailable");
  }
  if (!response.ok) return failed(response.status === 429 || response.status >= 500 ? "llm_unavailable" : "llm_rejected");

  /** @type {any} */ let payload;
  try {
    payload = await response.json();
  } catch {
    return failed("llm_bad_response");
  }
  if (payload?.stop_reason === "max_tokens" || !Array.isArray(payload?.content)) return failed("llm_bad_response");
  const block = payload.content.find((/** @type {any} */ item) => item?.type === "tool_use" && item.name === toolName);
  if (block === undefined || typeof block.input !== "object" || block.input === null) return failed("llm_bad_response");
  return { status: "ok", data: block.input, model: typeof payload.model === "string" ? payload.model : model };
};

module.exports = { callStructured };
