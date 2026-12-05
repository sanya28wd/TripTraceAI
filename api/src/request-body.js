"use strict";

const Busboy = require("busboy");
const { maxImageBytes } = require("./images-repo");

class InvalidBodyError extends Error {}

class PayloadTooLargeError extends Error {
  constructor() { super("Request body is too large."); this.name = "PayloadTooLargeError"; }
}

/**
 * @param {import("node:http").IncomingMessage} request
 * @param {number} limitBytes
 * @returns {Promise<Buffer>}
 */
const readBinaryBody = (request, limitBytes) => new Promise((resolve, reject) => {
  if (Number(request.headers["content-length"] ?? 0) > limitBytes) {
    request.resume();
    reject(new PayloadTooLargeError());
    return;
  }
  /** @type {Buffer[]} */
  const chunks = [];
  let total = 0;
  let tooLarge = false;
  request.on("data", (chunk) => {
    if (tooLarge) return;
    total += chunk.length;
    if (total > limitBytes) { tooLarge = true; chunks.length = 0; reject(new PayloadTooLargeError()); return; }
    chunks.push(chunk);
  });
  request.on("end", () => { if (!tooLarge) resolve(Buffer.concat(chunks)); });
  request.on("error", reject);
});

/** @param {import("node:http").IncomingMessage} request @returns {Promise<unknown>} */
const readJsonBody = async (request) => {
  const bytes = await readBinaryBody(request, 16 * 1024);
  if (bytes.byteLength === 0) return {};
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new InvalidBodyError("Request body must be valid JSON.");
  }
};

/** @typedef {{buffer: Buffer, filename: string, mimeType: string}} ClaimImage */
/** @typedef {{tripId?: string, description?: string, language?: string, imageConsent?: string, image?: ClaimImage}} MultipartClaim */

/** @param {import("node:http").IncomingMessage} request @returns {Promise<MultipartClaim>} */
const readMultipartBody = async (request) => {
  const contentType = request.headers["content-type"];
  if (typeof contentType !== "string" || !/^multipart\/form-data\s*(;|$)/i.test(contentType)) {
    throw new InvalidBodyError("Request must use multipart/form-data.");
  }
  const bytes = await readBinaryBody(request, maxImageBytes + 1024 * 1024);
  return new Promise((resolve, reject) => {
    const invalid = () => reject(new InvalidBodyError("Invalid or truncated multipart request."));
    let parser;
    try {
      parser = Busboy({ headers: request.headers, limits: {
        fieldSize: 10 * 1024, fileSize: maxImageBytes + 1, files: 1, fields: 10, parts: 12,
      } });
    } catch {
      invalid();
      return;
    }

    /** @type {Record<string, string>} */
    const fields = Object.create(null);
    /** @type {ClaimImage|undefined} */
    let image;
    parser.on("field", (name, value, info) => {
      if (info.nameTruncated || info.valueTruncated) invalid();
      else fields[name] = value;
    });
    parser.on("file", (name, file, info) => {
      file.on("error", invalid);
      if (name !== "itemImage" || !info.filename) {
        file.resume();
        return;
      }
      /** @type {Buffer[]} */
      const chunks = [];
      file.on("data", (chunk) => chunks.push(chunk));
      file.on("limit", () => reject(new InvalidBodyError("Image must be 5 MB or smaller.")));
      file.on("end", () => { image = { buffer: Buffer.concat(chunks), filename: info.filename, mimeType: info.mimeType }; });
    });
    for (const event of ["error", "fieldsLimit", "filesLimit", "partsLimit"]) parser.on(event, invalid);
    parser.on("close", () => resolve({
      tripId: fields.tripId, description: fields.description, language: fields.language,
      imageConsent: fields.imageConsent, ...(image ? { image } : {}),
    }));
    parser.end(bytes);
  });
};

module.exports = { InvalidBodyError, PayloadTooLargeError, readBinaryBody, readJsonBody, readMultipartBody };
