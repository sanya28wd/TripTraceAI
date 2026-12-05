"use strict";

/** @param {Response} response @param {number} limitBytes @returns {Promise<unknown>} */
const readProviderJson = async (response, limitBytes) => {
  if (response.body === null) throw new SyntaxError("Provider response has no body.");
  const reader = response.body.getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let total = 0;
  try {
    if (Number(response.headers.get("content-length")) > limitBytes) {
      await reader.cancel();
      throw new RangeError("Provider response exceeds its size limit.");
    }
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limitBytes) {
        await reader.cancel();
        throw new RangeError("Provider response exceeds its size limit.");
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks, total).toString("utf8"));
  } finally {
    reader.releaseLock();
  }
};

module.exports = { readProviderJson };
