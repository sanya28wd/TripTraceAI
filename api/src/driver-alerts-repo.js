"use strict";

const { appendAuditEvent } = require("./cases-repo");
const { withTransaction } = require("./db");
const { driverActions, driverTransitions, outcomeMessages } = require("./driver-actions");

/** @typedef {import("node:sqlite").DatabaseSync} DatabaseSync */
/** @typedef {import("./driver-actions").DriverAction} DriverAction */

/** @param {Record<string, unknown>} row */
const alertFromRow = (row) => {
  const outcome = /** @type {DriverAction | null} */ (row.outcome);
  return {
    alertId: row.alert_id, caseId: row.case_id, tripId: row.trip_id,
    createdAt: row.created_at, updatedAt: row.updated_at, readAt: row.read_at,
    alertStatus: outcome !== null ? "completed" : row.read_at === null ? "new" : "in_progress",
    caseStatus: row.status,
    detectedItem: JSON.parse(String(row.item_json)),
    allowedActions: outcome === null && row.status === "driver_alerted" ? driverActions : [],
    outcomeMessage: outcome === null ? null : outcomeMessages[outcome],
  };
};

/**
 * The inbox is scoped to its assigned driver. A completed action updates the alert,
 * case and audit event in one transaction.
 * @param {DatabaseSync} db
 * @param {string} driverId
 */
const createDriverInbox = (db, driverId) => {
  const assignedAlerts = "SELECT a.*, c.trip_id, c.status FROM driver_alerts a JOIN cases c USING (case_id) WHERE a.driver_id = ?";
  const listAlerts = db.prepare(assignedAlerts + " ORDER BY a.created_at DESC, a.alert_id");
  const getAlert = db.prepare(assignedAlerts + " AND a.alert_id = ?");

  const list = () => listAlerts.all(driverId).map(alertFromRow);

  /** @param {string} alertId */
  const get = (alertId) => {
    const row = getAlert.get(driverId, alertId);
    return row === undefined ? null : alertFromRow(row);
  };

  /** @param {string} alertId @param {string} occurredAt */
  const acknowledge = (alertId, occurredAt) => {
    db.prepare("UPDATE driver_alerts SET read_at = ?, updated_at = ? WHERE alert_id = ? AND driver_id = ? AND read_at IS NULL")
      .run(occurredAt, occurredAt, alertId, driverId);
    return get(alertId);
  };

  /** @param {string} alertId @param {DriverAction} action @param {string} occurredAt */
  const complete = (alertId, action, occurredAt) => {
    const changed = withTransaction(db, () => {
      const current = getAlert.get(driverId, alertId);
      if (current?.status !== "driver_alerted" || current.outcome !== null) return false;

      const transition = driverTransitions[action];
      const caseId = String(current.case_id);
      db.prepare("UPDATE cases SET status = ?, updated_at = ? WHERE case_id = ?")
        .run(transition.status, occurredAt, caseId);
      db.prepare("UPDATE driver_alerts SET outcome = ?, updated_at = ?, read_at = COALESCE(read_at, ?) WHERE alert_id = ?")
        .run(action, occurredAt, occurredAt, alertId);
      appendAuditEvent(db, {
        caseId, occurredAt, eventType: transition.eventType, actorType: "driver", status: transition.status, note: transition.note,
        details: transition.manualReviewReason === null ? null : { reason: transition.manualReviewReason },
      });
      return true;
    });
    return changed ? get(alertId) : null;
  };

  return { list, get, acknowledge, complete };
};

module.exports = { createDriverInbox };
