
"use strict";

/**
 * Thin client for the local Ollama API.
 *
 * Uses Ollama's /api/chat endpoint with JSON Schema structured output.
 * Supports text and base64 image content blocks.
 *
 * Never throws. Failures return { status: "failed", reason }.
 *
 * Environment:
 *   LLM_MODEL       default "qwen3-vl:8b-instruct"
 *   LLM_BASE_URL    default "http://localhost:11434"
 *   LLM_TIMEOUT_MS default 60000
 */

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

/** @param {string} reason */
const failed = (reason) => ({ status: "failed", reason });

/**
 * Converts Anthropic-style content blocks into Ollama's message format.
 * Ollama accepts text in content and base64 images in images.
 */
const convertContent = (content) => {
  const textParts = [];
  const images = [];

  for (const block of content ?? []) {
    if (block.type === "text" && typeof block.text === "string") {
      textParts.push(block.text);
      continue;
    }

    if (
      block.type === "image" &&
      block.source?.type === "base64" &&
      typeof block.source.data === "string"
    ) {
      images.push(block.source.data);
      continue;
    }

    return null;
  }

  return {
    content: textParts.join("\n"),
    images,
  };
};

/** @type {CallStructured} */
const callStructured = async ({
  system,
  content,
  toolName,
  toolDescription,
  inputSchema,
  maxTokens = 400,
}) => {
  const baseUrl = (process.env.LLM_BASE_URL ?? "http://localhost:11434")
    .replace(/\/+$/, "");

  const model = process.env.LLM_MODEL ?? "qwen3-vl:8b-instruct";
  const timeoutMs = Number(process.env.LLM_TIMEOUT_MS ?? 60000);

  const converted = convertContent(content);

  if (!converted) return failed("llm_invalid_request");

  const systemPrompt = [
    system,
    `You must return a valid JSON object matching the supplied schema.`,
    `Task: ${toolName}.`,
    `Description: ${toolDescription}.`,
    `Return JSON only. Do not include markdown or explanatory text.`,
  ].join("\n\n");

  let response;

  try {
    response = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        stream: false,
        messages: [
          {
            role: "system",
            content: systemPrompt,
          },
          {
            role: "user",
            content: converted.content,
            ...(converted.images.length > 0
              ? { images: converted.images }
              : {}),
          },
        ],
        format: inputSchema,
        keep_alive: "30m",          // keeps the model loaded between requests
        options: {
          temperature: 0,
          num_predict: maxTokens,
        },
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return failed("llm_unavailable");
  }

  if (!response.ok) {
    return failed(
      response.status === 429 || response.status >= 500
        ? "llm_unavailable"
        : "llm_rejected"
    );
  }

  let payload;

  try {
    payload = await response.json();
  } catch {
    return failed("llm_bad_response");
  }

  const responseContent = payload?.message?.content;

  if (
    typeof responseContent !== "string" ||
    responseContent.trim().length === 0
  ) {
    return failed("llm_bad_response");
  }

  let data;

  try {
    data = JSON.parse(responseContent);
  } catch {
    return failed("llm_bad_response");
  }

  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    return failed("llm_bad_response");
  }

  return {
    status: "ok",
    data,
    model: typeof payload.model === "string" ? payload.model : model,
  };
};

module.exports = { callStructured };
