"use strict";

const { Agent, Runner } = require("@openai/agents");

const runner = new Runner({ tracingDisabled: true });

/** @param {import("./llm-client").StructuredRequest} request @param {string} model @returns {Promise<import("./llm-client").StructuredResult>} */
const callOpenAI = async ({ system, content, toolName, inputSchema, maxTokens }, model) => {
  if (!process.env.OPENAI_API_KEY) return { status: "failed", reason: "llm_not_configured" };
  const timeoutMs = Number(process.env.LLM_TIMEOUT_MS || 30000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 4294967295) {
    return { status: "failed", reason: "llm_not_configured" };
  }

  try {
    const agent = new Agent({
      name: toolName,
      instructions: system,
      model,
      modelSettings: { maxTokens: maxTokens ?? 400, store: false },
      outputType: { type: "json_schema", name: toolName, strict: true, schema: inputSchema },
    });
    const message = content.map((item) => {
      if (item.type === "text") return { type: "input_text", text: item.text };
      if (item.type === "image" && item.source?.type === "base64") {
        return { type: "input_image", image: `data:${item.source.media_type};base64,${item.source.data}` };
      }
      throw new TypeError("Unsupported model input content");
    });
    const result = await runner.run(agent, [{ role: "user", content: message }], {
      maxTurns: 1,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (result.finalOutput === undefined || result.finalOutput === null) return { status: "failed", reason: "llm_bad_response" };
    return { status: "ok", data: result.finalOutput, model };
  } catch (error) {
    const status = typeof error?.status === "number" ? error.status : undefined;
    console.warn("OpenAI agent request failed", { model, errorType: error?.name, status });
    return { status: "failed", reason: status && status < 500 && status !== 429 ? "llm_rejected" : "llm_unavailable" };
  }
};

module.exports = { callOpenAI };
