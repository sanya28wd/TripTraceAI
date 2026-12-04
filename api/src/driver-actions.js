"use strict";

/** @typedef {"secure" | "no_item" | "ask_operations"} DriverAction */

/** @type {readonly DriverAction[]} */
const driverActions = Object.freeze(["secure", "no_item", "ask_operations"]);
const outcomeMessages = {
  secure: "Item secured. Operations will provide next steps.",
  no_item: "No item found was recorded. Operations has been asked to review.",
  ask_operations: "Your operations help request has been recorded.",
};

const driverTransitions = /** @type {const} */ ({
  secure: { status: "secured", eventType: "item_secured", note: "Driver confirmed the item is secure for operations guidance.", manualReviewReason: null },
  no_item: { status: "manual_review", eventType: "manual_review_requested", note: "Driver reported that no item was found.", manualReviewReason: "driver_reported_no_item" },
  ask_operations: { status: "manual_review", eventType: "manual_review_requested", note: "Driver requested help from operations.", manualReviewReason: "driver_requested_help" },
});

module.exports = { driverActions, driverTransitions, outcomeMessages };
