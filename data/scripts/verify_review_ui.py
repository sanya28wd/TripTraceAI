"""Exercise the real local review server with synthetic files and HTTP requests.

Run using the project's Python environment. This checks persistence, concurrent
edits, retry idempotency, coordinate validation, explicit negative decisions and
training-export eligibility. It never writes into a real review database.
"""

import hashlib
import json
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
import uuid
from pathlib import Path
from typing import cast

from PIL import Image


def request(url: str, body: dict[str, object] | None, headers: dict[str, str]) -> tuple[int, object]:
    payload: bytes | None = json.dumps(body).encode() if body is not None else None
    command: urllib.request.Request = urllib.request.Request(url, data=payload, headers={"Content-Type": "application/json", **headers})
    try:
        with urllib.request.urlopen(command, timeout=10) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read())


def require(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionError(message)


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="triptrace-review-smoke-") as directory:
        root: Path = Path(directory)
        bundle: Path = root / "bundle"
        (bundle / "images").mkdir(parents=True)
        tasks: list[dict[str, object]] = []
        for index in range(2):
            name: str = f"case-{index + 1}"
            path: Path = bundle / "images" / f"{name}.png"
            Image.new("RGB", (100, 80), (30 + index * 20, 90, 40)).save(path)
            tasks.append({"id": name, "image": f"images/{name}.png", "source_image": f"images/{name}.png",
                "sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "width": 100, "height": 80,
                "source_box": [10, 10, 40, 30], "capture_group": "fixture", "source_scene_id": index,
                "proposed_category": None, "context_prediction": {"label": "unknown", "visibility": "uncertain", "description": "synthetic fixture", "color": None},
                "crop_prediction": {"label": "unknown", "visibility": "uncertain", "description": "synthetic fixture", "color": None},
                "review_reasons": ["tiny_source_object"], "assistant_review": {"category": None, "status": "pending", "reviewer_kind": None}})
        categories: list[str] = ["smartphone", "laptop", "suitcase", "wallet", "backpack", "clothing", "keys", "glasses", "handbag", "other_portable_item"]
        (bundle / "manifest.json").write_text(json.dumps({"schema_version": 1, "dataset_id": "http-smoke", "dataset_name": "HTTP smoke fixture", "categories": categories, "tasks": tasks}))
        server: Path = Path(__file__).with_name("review_server.py")
        process: subprocess.Popen[str] = subprocess.Popen([sys.executable, str(server), "--bundle", str(bundle), "--state", str(root / "state" / "reviews.sqlite3"), "--port", "0"], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        try:
            if process.stdout is None:
                raise RuntimeError("Review server has no startup output stream")
            line: str = process.stdout.readline()
            if not line:
                raise RuntimeError(f"Review server failed to start: {process.stderr.read() if process.stderr else ''}")
            startup: dict[str, object] = json.loads(line)
            base: str = cast(str, startup["url"])
            status, payload = request(base + "/api/tasks", None, {})
            require(status == 200, "Task listing failed")
            snapshot: dict[str, object] = cast(dict[str, object], payload)
            require(len(cast(list[object], snapshot["tasks"])) == 2, "Fixture tasks were not loaded")
            body: dict[str, object] = {"request_id": str(uuid.uuid4()), "expected_version": 0, "status": "approved", "reviewer": "Integration reviewer", "note": "Real HTTP test",
                "annotations": [{"id": "box-1", "category": "smartphone", "box": [12, 11, 42, 31], "color": "black", "description": "rectangular fixture"}], "confirmed_no_target": False}
            status, payload = request(base + "/api/review/case-1", body, {})
            require(status == 200 and cast(dict[str, object], payload)["version"] == 1, "Approval did not save")
            status, duplicate = request(base + "/api/review/case-1", body, {})
            require(status == 200 and duplicate == payload, "Retry idempotency failed")
            status, _ = request(base + "/api/review/case-2", body, {})
            require(status == 409, "A request ID was reused across cases")
            status, _ = request(base + "/api/review/case-1", {**body, "request_id": str(uuid.uuid4())}, {})
            require(status == 409, "A stale edit overwrote saved work")
            invalid: dict[str, object] = {**body, "request_id": str(uuid.uuid4()), "expected_version": 1,
                "annotations": [{"id": "box-1", "category": "smartphone", "box": [0, 0, 101, 30], "color": "", "description": ""}]}
            status, _ = request(base + "/api/review/case-1", invalid, {})
            require(status == 400, "An out-of-bounds box was accepted")
            negative: dict[str, object] = {**body, "request_id": str(uuid.uuid4()), "status": "no_target", "annotations": []}
            status, _ = request(base + "/api/review/case-2", negative, {})
            require(status == 400, "A negative was saved without explicit confirmation")
            deferred: dict[str, object] = {**body, "request_id": str(uuid.uuid4()), "status": "deferred", "annotations": []}
            status, _ = request(base + "/api/review/case-2", deferred, {})
            require(status == 200, "Unidentifiable decision failed")
            status, exported = request(base + "/api/export", None, {})
            require(status == 200, "Review export failed")
            records: list[dict[str, object]] = cast(dict[str, list[dict[str, object]]], exported)["records"]
            require(records[0]["training_eligible"] is True and records[1]["training_eligible"] is False, "Deferred case leaked into training export")
            require(len(cast(dict[str, list[object]], exported)["events"]) == 2, "Retry created a duplicate audit event")
            require(cast(list[dict[str, object]], records[0]["target_annotations"])[0]["class_id"] == 0, "Phone class ID changed")
            status, _ = request(base + "/api/tasks", None, {"Host": "evil.invalid"})
            require(status == 403, "Unexpected Host was accepted")
            status, _ = request(base + "/api/review/case-1", body, {"Origin": "https://evil.invalid"})
            require(status == 403, "Cross-origin write was accepted")
            with urllib.request.urlopen(base + "/api/image/case-1", timeout=10) as image:
                require(image.read().startswith(b"\x89PNG"), "Original image route failed")
            print("Review UI HTTP smoke passed: saves, idempotency, conflict protection, coordinates, negative confirmation, export and local access guards.")
        finally:
            process.terminate()
            process.communicate(timeout=10)
        connection_check: subprocess.CompletedProcess[str] = subprocess.run([sys.executable, "-c", "import sqlite3,sys; c=sqlite3.connect(sys.argv[1]); assert c.execute('select count(*) from reviews').fetchone()[0]==2; print('Saved decisions persisted after shutdown.')", str(root / "state/reviews.sqlite3")], check=True, capture_output=True, text=True)
        print(connection_check.stdout.strip())


if __name__ == "__main__":
    main()
