"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const databaseFileName = "triptrace.sqlite";

// IF NOT EXISTS makes startup safe to repeat: the first start creates the tables, later
// starts keep the existing rows. Field names mirror docs/case-schema.md.
const schema = `
CREATE TABLE IF NOT EXISTS trips (
  trip_id     TEXT PRIMARY KEY,
  created_at  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS cases (
  case_id      TEXT PRIMARY KEY,
  trip_id      TEXT NOT NULL REFERENCES trips(trip_id),
  status       TEXT NOT NULL,
  source_type  TEXT NOT NULL CHECK (source_type IN ('detection', 'passenger_claim', 'manual_entry')),
  privacy      TEXT NOT NULL DEFAULT 'not_started',
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS cases_by_trip ON cases(trip_id);

CREATE TABLE IF NOT EXISTS images (
  image_id               TEXT PRIMARY KEY,
  case_id                TEXT NOT NULL REFERENCES cases(case_id),
  content_type           TEXT NOT NULL,
  size_bytes             INTEGER NOT NULL,
  sha256                 TEXT NOT NULL,
  storage_key            TEXT NOT NULL UNIQUE,
  uploaded_at            TEXT NOT NULL,
  redaction_status       TEXT NOT NULL DEFAULT 'not_started',
  redaction_report_json  TEXT
);
CREATE INDEX IF NOT EXISTS images_by_case ON images(case_id);

CREATE TABLE IF NOT EXISTS audit_events (
  event_id      TEXT PRIMARY KEY,
  case_id       TEXT NOT NULL REFERENCES cases(case_id),
  event_type    TEXT NOT NULL,
  occurred_at   TEXT NOT NULL,
  actor_type    TEXT NOT NULL,
  status        TEXT,
  note          TEXT,
  details_json  TEXT
);
CREATE INDEX IF NOT EXISTS audit_events_by_case ON audit_events(case_id, occurred_at);

CREATE TABLE IF NOT EXISTS detection_results (
  case_id      TEXT PRIMARY KEY REFERENCES cases(case_id),
  image_id     TEXT NOT NULL UNIQUE REFERENCES images(image_id),
  input_sha256 TEXT NOT NULL,
  result_json  TEXT NOT NULL
);

-- Item crops from the trained detector, cut from the stored redacted image.
CREATE TABLE IF NOT EXISTS detection_crops (
  crop_id      TEXT PRIMARY KEY,
  case_id      TEXT NOT NULL REFERENCES cases(case_id),
  image_id     TEXT NOT NULL REFERENCES images(image_id),
  storage_key  TEXT NOT NULL UNIQUE,
  size_bytes   INTEGER NOT NULL,
  sha256       TEXT NOT NULL,
  created_at   TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS driver_alerts (
  alert_id    TEXT PRIMARY KEY,
  case_id     TEXT NOT NULL UNIQUE REFERENCES cases(case_id),
  driver_id   TEXT NOT NULL,
  vehicle_id  TEXT NOT NULL,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  read_at     TEXT,
  outcome     TEXT CHECK (outcome IN ('secure', 'no_item', 'ask_operations')),
  item_json   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS driver_alerts_by_driver ON driver_alerts(driver_id, created_at);

-- Ride demo (api/src/ride-demo.js): the redacted cabin photos before and after one trip, with
-- what the detector saw in each. case_id is set when the after photo opened a detection case.
CREATE TABLE IF NOT EXISTS ride_photos (
  trip_id                TEXT NOT NULL REFERENCES trips(trip_id),
  phase                  TEXT NOT NULL CHECK (phase IN ('before', 'after')),
  storage_key            TEXT NOT NULL UNIQUE,
  content_type           TEXT NOT NULL,
  size_bytes             INTEGER NOT NULL,
  sha256                 TEXT NOT NULL,
  taken_at               TEXT NOT NULL,
  redaction_report_json  TEXT,
  detection_json         TEXT NOT NULL,
  case_id                TEXT REFERENCES cases(case_id),
  crops_json             TEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (trip_id, phase)
);

-- One passenger report per ride-demo trip.
CREATE TABLE IF NOT EXISTS ride_claims (
  trip_id       TEXT PRIMARY KEY REFERENCES trips(trip_id),
  case_id       TEXT NOT NULL REFERENCES cases(case_id),
  category      TEXT NOT NULL,
  description   TEXT NOT NULL,
  submitted_at  TEXT NOT NULL
);
`;

/**
 * Phase 4 migration. A database created in Phase 3 has no redaction columns; CREATE TABLE IF NOT
 * EXISTS will not add them. Rows that already exist were stored before redaction existed, so they
 * get the default 'not_started' and are never served (see getServableImage).
 * @param {DatabaseSync} db
 */
const migrateImageRedactionColumns = (db) => {
  const columns = new Set(db.prepare("PRAGMA table_info(images)").all().map((column) => String(column.name)));
  if (!columns.has("redaction_status")) {
    db.exec("ALTER TABLE images ADD COLUMN redaction_status TEXT NOT NULL DEFAULT 'not_started';");
  }
  if (!columns.has("redaction_report_json")) {
    db.exec("ALTER TABLE images ADD COLUMN redaction_report_json TEXT;");
  }
};

/**
 * Opens (creating if needed) the SQLite database inside dataDir and ensures the schema exists.
 * @param {string} dataDir
 * @returns {DatabaseSync}
 */
const openDatabase = (dataDir) => {
  fs.mkdirSync(dataDir, { recursive: true });
  const db = new DatabaseSync(path.join(dataDir, databaseFileName));
  // SQLite ignores REFERENCES unless this is switched on for every connection.
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(schema);
  migrateImageRedactionColumns(db);
  return db;
};

/**
 * Runs work inside one transaction: every write inside it is saved together, or (if anything
 * throws) none of them are.
 * @template T
 * @param {DatabaseSync} db
 * @param {() => T} work
 * @returns {T}
 */
const withTransaction = (db, work) => {
  db.exec("BEGIN IMMEDIATE;");
  try {
    const result = work();
    db.exec("COMMIT;");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK;");
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "Operation failed and cleanup also failed.");
    }
    throw error;
  }
};

module.exports = { databaseFileName, openDatabase, withTransaction };
