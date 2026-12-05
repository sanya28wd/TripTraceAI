"use strict";

const { setTimeout: delay } = require("node:timers/promises");
const { readProviderJson } = require("./provider-response");

/** @type {import("./llm-client").CallStructured} */
const callOllama = async ({ system, content, inputSchema, maxTokens }) => {
  const baseUrl = (process.env.LLM_BASE_URL || "http://localhost:11434").replace(/\/+$/, "");
  const model = process.env.LLM_MODEL || "qwen3-vl:8b-instruct";
  const timeoutMs = Number(process.env.LLM_TIMEOUT_MS || 180000);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 4294967295) {
    return { status: "failed", reason: "llm_not_configured" };
  }
  const texts = content.filter((block) => block.type === "text").map((block) => block.text);
  const images = content.filter((block) => block.type === "image").map((block) => block.source.data);
  const body = JSON.stringify({
    model,
    stream: false,
    messages: [
      { role: "system", content: system },
      { role: "user", content: texts.join("\n"), ...(images.length ? { images } : {}) },
    ],
    format: inputSchema,
    keep_alive: "30m",
    options: { temperature: 0, num_predict: maxTokens ?? 400 },
  });
  const signal = AbortSignal.timeout(timeoutMs);

  for (const attempt of [1, 2]) {
    try {
      const response = await fetch(`${baseUrl}/api/chat`, {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body,
        signal,
      });
      if (response.ok) {
        try {
          const payload = /** @type {{message?: {content?: unknown}, done_reason?: unknown, model?: unknown}|null} */ (
            await readProviderJson(response, 1024 * 1024)
          );
          if (typeof payload?.message?.content !== "string") return { status: "failed", reason: "llm_bad_response" };
          const value = JSON.parse(payload.message.content);
          if (payload.done_reason === "length" || typeof value !== "object" || value === null || Array.isArray(value)) {
            return { status: "failed", reason: "llm_bad_response" };
          }
          return { status: "ok", data: value, model: typeof payload.model === "string" ? payload.model : model };
        } catch (error) {
          if (signal.aborted) return { status: "failed", reason: "llm_unavailable" };
          if (!(error instanceof SyntaxError || error instanceof RangeError)) throw error;
          return { status: "failed", reason: "llm_bad_response" };
        }
      }
      await response.body?.cancel();
      if (response.status < 500 && response.status !== 429) {
        return { status: "failed", reason: "llm_rejected" };
      }
      console.warn("Ollama request failed", { model, attempt, status: response.status });
    } catch (error) {
      console.warn("Ollama request failed", { model, attempt, errorType: error?.name });
    }
    if (attempt === 1 && !signal.aborted) await delay(150);
    if (signal.aborted) break;
  }
  return { status: "failed", reason: "llm_unavailable" };
};

module.exports = { callOllama };
