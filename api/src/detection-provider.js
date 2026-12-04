"use strict";

/** @typedef {{category: string, colour: string, seatAreaHint: string}} CandidateItem */
/** @typedef {{x: number, y: number, width: number, height: number}} BoundingBox */
/** @typedef {{kind: "candidate", providerVersion: string, item: CandidateItem, confidence?: number, boundingBox?: BoundingBox} | {kind: "no_item", providerVersion: string}} DetectionResult */
/** @typedef {{inputSha256: string, bytes: Uint8Array, contentType: import("./images-repo").ImageContentType}} ApprovedDetectionInput */
/** @typedef {(input: ApprovedDetectionInput) => Promise<DetectionResult>} DetectionProvider */

const bagFixtureDigest = "6f04849b0319b353983ee66b437e24d29d96d369e4914178c71224fc8433747b";

const emptySeatFixtureDigest = "e54f4e1a68fdec8b3aa760a47bcb074562bf2b656879c871679da536664f0598";

class UnsupportedFixtureError extends Error {
  constructor() {
    super("This image is not an approved Phase 5 demo fixture.");
    this.name = "UnsupportedFixtureError";
  }
}

/** @type {DetectionProvider} */
const simulateDetection = async ({ inputSha256 }) => {
  if (inputSha256 === emptySeatFixtureDigest) return { kind: "no_item", providerVersion: "simulation-v1" };
  if (inputSha256 !== bagFixtureDigest) throw new UnsupportedFixtureError();
  return {
    kind: "candidate",
    providerVersion: "simulation-v1",
    item: { category: "bag", colour: "black", seatAreaHint: "right_seat" },
  };
};

module.exports = { simulateDetection, UnsupportedFixtureError };
