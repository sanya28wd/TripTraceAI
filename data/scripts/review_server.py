"""Serve a private dataset reviewer on 127.0.0.1; save decisions in a local SQLite file.

Run with explicit --bundle, --state and --port arguments. A bundle contains a
manifest.json and its immutable images/. No files are written into the bundle.
Only explicit approvals and confirmed no-target decisions are training eligible;
drafts, deferred objects and exclusions never become negative examples. Exports
retain source hashes, edited boxes, reviewer names and a transactional event log.
The server refuses other Host/Origin values and never binds a public interface.
"""

import argparse
import hashlib
import json
import re
import sqlite3
from contextlib import closing
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Literal, TypedDict, cast
from urllib.parse import unquote, urlsplit


Status = Literal["pending", "draft", "approved", "deferred", "excluded", "no_target"]
TARGET_CATEGORIES: tuple[str, ...] = ("smartphone", "laptop", "suitcase", "wallet", "backpack", "clothing", "keys", "glasses", "handbag")


class Prediction(TypedDict):
    label: str
    visibility: str
    description: str
    color: str | None


class AssistantReview(TypedDict):
    category: str | None
    status: str
    reviewer_kind: str | None


class Task(TypedDict):
    id: str
    image: str
    source_image: str
    sha256: str
    width: int
    height: int
    source_box: list[int]
    capture_group: str
    source_scene_id: int
    proposed_category: str | None
    context_prediction: Prediction
    crop_prediction: Prediction
    review_reasons: list[str]
    assistant_review: AssistantReview


class Manifest(TypedDict):
    schema_version: int
    dataset_id: str
    dataset_name: str
    categories: list[str]
    tasks: list[Task]


class Annotation(TypedDict):
    id: str
    category: str | None
    box: list[int]
    color: str
    description: str


class Review(TypedDict):
    task_id: str
    version: int
    status: Status
    reviewer: str
    note: str
    annotations: list[Annotation]
    confirmed_no_target: bool
    updated_at: str | None


class SaveCommand(TypedDict):
    request_id: str
    expected_version: int
    status: Status
    reviewer: str
    note: str
    annotations: list[Annotation]
    confirmed_no_target: bool


class ReviewConflictError(RuntimeError):
    """The supplied version or idempotency key conflicts with saved work."""


def validate_box(box: object, width: int, height: int) -> list[int]:
    if not isinstance(box, list) or len(box) != 4 or any(type(value) is not int for value in box):
        raise ValueError("A box needs four integer pixel coordinates.")
    coordinates: list[int] = cast(list[int], box)
    if not 0 <= coordinates[0] < coordinates[2] <= width or not 0 <= coordinates[1] < coordinates[3] <= height:
        raise ValueError(f"Box must have positive width and height inside the {width}×{height} image.")
    return list(coordinates)


def load_manifest(bundle: Path) -> Manifest:
    manifest: Manifest = cast(Manifest, json.loads((bundle / "manifest.json").read_text()))
    if manifest["schema_version"] != 1 or manifest["categories"] != [*TARGET_CATEGORIES, "other_portable_item"]:
        raise ValueError("Unsupported review bundle schema or item categories.")
    ids: set[str] = set()
    images: set[str] = set()
    if not manifest["tasks"]:
        raise ValueError("The review bundle has no tasks.")
    for task in manifest["tasks"]:
        if re.fullmatch(r"[A-Za-z0-9_-]+", task["id"]) is None or task["id"] in ids or task["image"] in images:
            raise ValueError(f"Task IDs and source images must be unique: {task['id']}")
        path: Path = (bundle / task["image"]).resolve(strict=True)
        if path.parent != bundle / "images" or not path.is_file() or path.suffix != ".png":
            raise ValueError(f"Image is outside this bundle's images directory: {task['id']}")
        if hashlib.sha256(path.read_bytes()).hexdigest() != task["sha256"]:
            raise ValueError(f"Image SHA-256 changed: {task['id']}")
        validate_box(task["source_box"], task["width"], task["height"])
        if task["proposed_category"] is not None and task["proposed_category"] not in manifest["categories"]:
            raise ValueError(f"Unknown proposed category: {task['id']}")
        ids.add(task["id"])
        images.add(task["image"])
    return manifest


def connect(state: Path) -> sqlite3.Connection:
    connection: sqlite3.Connection = sqlite3.connect(state, timeout=5)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    return connection


def initialize_state(state: Path, manifest_sha256: str) -> None:
    state.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    with closing(connect(state)) as connection, connection:
        connection.executescript("""
            CREATE TABLE IF NOT EXISTS metadata (name TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS reviews (task_id TEXT PRIMARY KEY, version INTEGER NOT NULL, document TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS events (request_id TEXT PRIMARY KEY, task_id TEXT NOT NULL,
                request_sha256 TEXT NOT NULL, document TEXT NOT NULL);
        """)
        stored: sqlite3.Row | None = connection.execute("SELECT value FROM metadata WHERE name = 'manifest_sha256'").fetchone()
        if stored is not None and stored["value"] != manifest_sha256:
            raise ValueError("This review database belongs to a different bundle. Choose a new --state path.")
        connection.execute("INSERT OR IGNORE INTO metadata VALUES ('manifest_sha256', ?)", (manifest_sha256,))
    state.chmod(0o600)


def initial_review(task: Task) -> Review:
    return {"task_id": task["id"], "version": 0, "status": "pending", "reviewer": "", "note": "",
            "annotations": [{"id": task["id"] + "-source", "category": task["proposed_category"],
                             "box": list(task["source_box"]), "color": "", "description": ""}],
            "confirmed_no_target": False, "updated_at": None}


def read_review(connection: sqlite3.Connection, task: Task) -> Review:
    row: sqlite3.Row | None = connection.execute("SELECT document FROM reviews WHERE task_id = ?", (task["id"],)).fetchone()
    return cast(Review, json.loads(row["document"])) if row is not None else initial_review(task)


def validate_command(value: object, task: Task, categories: list[str]) -> SaveCommand:
    fields: set[str] = {"request_id", "expected_version", "status", "reviewer", "note", "annotations", "confirmed_no_target"}
    if not isinstance(value, dict) or set(value) != fields:
        raise ValueError("Save request has missing or unexpected fields.")
    command: SaveCommand = cast(SaveCommand, value)
    if not isinstance(command["request_id"], str) or re.fullmatch(r"[A-Za-z0-9_-]{8,80}", command["request_id"]) is None:
        raise ValueError("Save request needs a valid unique request ID.")
    if type(command["expected_version"]) is not int or command["expected_version"] < 0:
        raise ValueError("Review version must be a nonnegative integer.")
    if not isinstance(command["status"], str) or command["status"] not in {"draft", "approved", "deferred", "excluded", "no_target"}:
        raise ValueError("Unknown review decision.")
    if not isinstance(command["reviewer"], str) or len(command["reviewer"]) > 100:
        raise ValueError("Reviewer name must be at most 100 characters.")
    if not isinstance(command["note"], str) or len(command["note"]) > 4000:
        raise ValueError("Review note must be at most 4000 characters.")
    if command["status"] != "draft" and not command["reviewer"].strip():
        raise ValueError("Enter your reviewer name before recording a decision.")
    if command["status"] == "excluded" and not command["note"].strip():
        raise ValueError("Add a short reason for excluding this image.")
    if type(command["confirmed_no_target"]) is not bool:
        raise ValueError("No-target confirmation must be true or false.")
    if not isinstance(command["annotations"], list) or len(command["annotations"]) > 30:
        raise ValueError("Use no more than 30 boxes per image.")
    if command["status"] == "approved" and not command["annotations"]:
        raise ValueError("Add a labelled box, or explicitly choose No target object.")
    if command["status"] == "no_target" and (not command["confirmed_no_target"] or command["annotations"]):
        raise ValueError("Confirm that the whole image has no target object; this decision must have no boxes.")
    if command["status"] != "no_target" and command["confirmed_no_target"]:
        raise ValueError("No-target confirmation conflicts with this decision.")
    ids: set[str] = set()
    for annotation in command["annotations"]:
        if not isinstance(annotation, dict) or set(annotation) != {"id", "category", "box", "color", "description"}:
            raise ValueError("A box has missing or unexpected fields.")
        if not isinstance(annotation["id"], str) or re.fullmatch(r"[A-Za-z0-9_-]{1,100}", annotation["id"]) is None or annotation["id"] in ids:
            raise ValueError("Each box needs a unique ID.")
        ids.add(annotation["id"])
        if annotation["category"] is not None and annotation["category"] not in categories:
            raise ValueError("Select a supported item category.")
        if command["status"] == "approved" and annotation["category"] is None:
            raise ValueError("Select a category for every box before approving.")
        validate_box(annotation["box"], task["width"], task["height"])
        if not isinstance(annotation["color"], str) or len(annotation["color"]) > 80:
            raise ValueError("Object color must be at most 80 characters.")
        if not isinstance(annotation["description"], str) or len(annotation["description"]) > 1200:
            raise ValueError("Object description must be at most 1200 characters.")
    return command


def save_review(state: Path, task: Task, command: SaveCommand) -> Review:
    request_hash: str = hashlib.sha256(json.dumps(command, sort_keys=True).encode()).hexdigest()
    with closing(connect(state)) as connection, connection:
        connection.execute("BEGIN IMMEDIATE")
        prior: sqlite3.Row | None = connection.execute("SELECT task_id, request_sha256, document FROM events WHERE request_id = ?", (command["request_id"],)).fetchone()
        if prior is not None:
            if prior["task_id"] != task["id"] or prior["request_sha256"] != request_hash:
                raise ReviewConflictError("This request ID was already used for a different change.")
            return cast(Review, json.loads(prior["document"]))
        current: Review = read_review(connection, task)
        if current["version"] != command["expected_version"]:
            raise ReviewConflictError("This case changed in another tab. Reload the case before saving.")
        review: Review = {"task_id": task["id"], "version": current["version"] + 1, "status": command["status"],
            "reviewer": command["reviewer"].strip(), "note": command["note"], "annotations": command["annotations"],
            "confirmed_no_target": command["confirmed_no_target"], "updated_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
        document: str = json.dumps(review)
        connection.execute("INSERT INTO reviews VALUES (?, ?, ?) ON CONFLICT(task_id) DO UPDATE SET version=excluded.version, document=excluded.document", (task["id"], review["version"], document))
        connection.execute("INSERT INTO events VALUES (?, ?, ?, ?)", (command["request_id"], task["id"], request_hash, document))
    return review


def snapshot(manifest: Manifest, state: Path) -> dict[str, object]:
    with closing(connect(state)) as connection, connection:
        connection.execute("BEGIN")
        tasks: list[dict[str, object]] = [{**task, "review": read_review(connection, task)} for task in manifest["tasks"]]
    return {"dataset_id": manifest["dataset_id"], "dataset_name": manifest["dataset_name"], "categories": manifest["categories"], "tasks": tasks}


def export_reviews(manifest: Manifest, state: Path) -> dict[str, object]:
    records: list[dict[str, object]] = []
    with closing(connect(state)) as connection, connection:
        connection.execute("BEGIN")
        for task in manifest["tasks"]:
            review: Review = read_review(connection, task)
            target_boxes: list[dict[str, object]] = []
            for annotation in review["annotations"]:
                if annotation["category"] not in TARGET_CATEGORIES:
                    continue
                left, top, right, bottom = annotation["box"]
                target_boxes.append({**annotation, "class_id": TARGET_CATEGORIES.index(cast(str, annotation["category"])),
                    "yolo": [(left + right) / (2 * task["width"]), (top + bottom) / (2 * task["height"]),
                             (right - left) / task["width"], (bottom - top) / task["height"]]})
            eligible: bool = (review["status"] == "approved" and bool(target_boxes)) or review["status"] == "no_target"
            records.append({"task_id": task["id"], "source_image": task["source_image"], "source_sha256": task["sha256"],
                "width": task["width"], "height": task["height"], "source_box": task["source_box"],
                "capture_group": task["capture_group"], "source_scene_id": task["source_scene_id"],
                "review": review, "target_annotations": target_boxes if eligible else [], "training_eligible": eligible})
        events: list[dict[str, object]] = [dict(row) for row in connection.execute("SELECT request_id, task_id, document FROM events ORDER BY rowid")]
    return {"schema_version": 1, "dataset_id": manifest["dataset_id"], "exported_at": datetime.now(timezone.utc).isoformat(),
            "target_categories": list(TARGET_CATEGORIES), "records": records, "events": events}


def make_handler(bundle: Path, manifest: Manifest, state: Path, assets: Path) -> type[BaseHTTPRequestHandler]:
    tasks: dict[str, Task] = {task["id"]: task for task in manifest["tasks"]}
    files: dict[str, tuple[str, str]] = {"/": ("index.html", "text/html; charset=utf-8"),
        "/app.js": ("app.js", "text/javascript; charset=utf-8"), "/model.js": ("model.js", "text/javascript; charset=utf-8"),
        "/app.css": ("app.css", "text/css; charset=utf-8")}

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:
            print(json.dumps({"event": "review_http", "message": format % args}), flush=True)

        def trusted_request(self) -> bool:
            port: int = self.server.server_address[1]
            host: str = self.headers.get("Host", "")
            origin: str | None = self.headers.get("Origin")
            return host in {f"127.0.0.1:{port}", f"localhost:{port}"} and (origin is None or origin == f"http://{host}")

        def send_bytes(self, status: int, payload: bytes, content_type: str) -> None:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Cross-Origin-Resource-Policy", "same-origin")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'")
            self.end_headers()
            self.wfile.write(payload)

        def send_json(self, status: int, payload: object) -> None:
            self.send_bytes(status, json.dumps(payload).encode(), "application/json; charset=utf-8")

        def do_GET(self) -> None:
            if not self.trusted_request():
                self.send_json(403, {"error": "This reviewer accepts local, same-origin requests only."})
                return
            route: str = unquote(urlsplit(self.path).path)
            if route in files:
                name, content_type = files[route]
                self.send_bytes(200, (assets / name).read_bytes(), content_type)
            elif route == "/api/tasks":
                self.send_json(200, snapshot(manifest, state))
            elif route == "/api/export":
                self.send_json(200, export_reviews(manifest, state))
            elif route.startswith("/api/image/") and route.removeprefix("/api/image/") in tasks:
                task: Task = tasks[route.removeprefix("/api/image/")]
                self.send_bytes(200, (bundle / task["image"]).read_bytes(), "image/png")
            else:
                self.send_json(404, {"error": "Review resource not found."})

        def do_POST(self) -> None:
            if not self.trusted_request():
                self.send_json(403, {"error": "This reviewer accepts local, same-origin requests only."})
                return
            route: str = unquote(urlsplit(self.path).path)
            task_id: str = route.removeprefix("/api/review/")
            if not route.startswith("/api/review/") or task_id not in tasks:
                self.send_json(404, {"error": "Review task not found."})
                return
            try:
                length: int = int(self.headers.get("Content-Length", "0"))
                if not 0 < length <= 262144:
                    raise ValueError("Save request must be between 1 byte and 256 KiB.")
                value: object = json.loads(self.rfile.read(length))
                command: SaveCommand = validate_command(value, tasks[task_id], manifest["categories"])
                self.send_json(200, save_review(state, tasks[task_id], command))
            except ReviewConflictError as error:
                self.send_json(409, {"error": str(error)})
            except ValueError as error:
                self.send_json(400, {"error": str(error)})
            except sqlite3.OperationalError as error:
                print(json.dumps({"event": "review_storage_error", "task_id": task_id, "error": str(error)}), flush=True)
                self.send_json(503, {"error": "Review storage is unavailable. Your change was not confirmed; retry saving."})

    return Handler


def main() -> None:
    parser: argparse.ArgumentParser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", required=True, type=Path)
    parser.add_argument("--state", required=True, type=Path)
    parser.add_argument("--port", required=True, type=int)
    args: argparse.Namespace = parser.parse_args()
    if not 0 <= args.port <= 65535:
        raise ValueError("Port must be between 0 and 65535.")
    bundle: Path = args.bundle.resolve(strict=True)
    state: Path = args.state.resolve()
    if bundle == state or bundle in state.parents:
        raise ValueError("Keep the review database outside the immutable source bundle.")
    manifest: Manifest = load_manifest(bundle)
    initialize_state(state, hashlib.sha256((bundle / "manifest.json").read_bytes()).hexdigest())
    server: ThreadingHTTPServer = ThreadingHTTPServer(("127.0.0.1", args.port), make_handler(bundle, manifest, state, Path(__file__).resolve().parents[1] / "review-ui"))
    print(json.dumps({"event": "review_server_ready", "url": f"http://127.0.0.1:{server.server_port}", "tasks": len(manifest["tasks"]), "state": str(state)}), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print(json.dumps({"event": "review_server_stopped"}), flush=True)
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
