/** @param {import("./types.js").ReviewCase} reviewCase */
export function requiresVerification(reviewCase) {
  return reviewCase.isSensitive || reviewCase.requiresHandoverVerification;
}
