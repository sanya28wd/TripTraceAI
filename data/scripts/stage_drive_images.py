"""Copy a grounded Drive image manifest into an isolated, annotation-pending dataset.

Run: python stage_drive_images.py MANIFEST OUTPUT WORKERS
Public Drive download access is required. Existing verified images can be reused
only with the same source manifest. No detector labels or training splits are made.
"""

import hashlib
import json
import re
import sys
import time
import urllib.error
import urllib.request
from collections import Counter
from concurrent.futures import Future, ThreadPoolExecutor, as_completed
from pathlib import Path
from typing import Literal, TypedDict, cast

from PIL import Image


class DriveFile(TypedDict):
    id: str
    name: str
    mime_type: str
    size: int


class Manifest(TypedDict):
    source_folder: str
    folder_name: str
    file_count: int
    total_bytes: int
    files: list[DriveFile]


class ImageRecord(TypedDict):
    image: str
    drive_id: str
    bytes: int
    sha256: str
    rgb_sha256: str
    width: int
    height: int
    mode: str
    capture_group: str
    original_split: str
    scene_id: int
    filename_seat_labels: list[int]


class PendingAnnotation(TypedDict):
    image: str
    sha256: str
    capture_group: str
    source_scene_id: int
    filename_seat_labels: list[int]
    annotation_status: Literal["pending_review"]
    boxes: None
    split_assignment: Literal["unassigned"]
    privacy_review: Literal["pending"]


class AuditReport(TypedDict):
    source_folder: str
    files: int
    bytes: int
    capture_groups: dict[str, int]
    image_sizes: dict[str, int]
    filename_seat_label_counts: dict[str, int]
    images_with_filename_label_4: int
    byte_duplicate_groups: list[list[str]]
    pixel_duplicate_groups: list[list[str]]
    source_license_status: str
    detector_annotations: str
    training_authorized: bool
    status: str


def inspect_image(path: Path, item: DriveFile) -> ImageRecord:
    """Validate the complete PNG and retain byte/pixel hashes without modifying it."""
    if path.stat().st_size != item["size"]:
        raise ValueError(f"Download size mismatch for Drive file {item['id']}: {path}; expected {item['size']} bytes, got {path.stat().st_size}")
    with Image.open(path) as image:
        if image.format != "PNG":
            raise ValueError(f"Expected PNG for Drive file {item['id']}, got {image.format}: {path}")
        image.verify()
    match: re.Match[str] | None = re.fullmatch(r"(.+)_(train|test)_imageID_(\d+)_GT_([0-6])_([0-6])_([0-6])\.png", item["name"])
    if match is None:
        raise ValueError(f"Unrecognized filename label format: {item['name']}")
    with Image.open(path) as image:
        image.load()
        width, height = image.size
        mode: str = image.mode
        rgb_hash: str = hashlib.sha256(image.convert("RGB").tobytes()).hexdigest()
    return ImageRecord(image=f"images/{item['name']}", drive_id=item["id"], bytes=path.stat().st_size,
                       sha256=hashlib.sha256(path.read_bytes()).hexdigest(), rgb_sha256=rgb_hash,
                       width=width, height=height, mode=mode, capture_group=match[1],
                       original_split=match[2], scene_id=int(match[3]),
                       filename_seat_labels=[int(match[index]) for index in (4, 5, 6)])


def download_file(item: DriveFile, destination: Path) -> ImageRecord:
    """Ensure one public Drive image is complete, with explicit retries and warnings."""
    final: Path = destination / item["name"]
    if final.exists():
        return inspect_image(final, item)
    temporary: Path = destination / f"{item['name']}.part"
    url: str = f"https://drive.google.com/uc?export=download&id={item['id']}"
    for attempt in range(1, 5):
        try:
            request: urllib.request.Request = urllib.request.Request(url, headers={"User-Agent": "TripTraceAI-dataset-preparation/1.0"})
            with urllib.request.urlopen(request, timeout=60) as response, temporary.open("wb") as target:
                content_type: str = response.headers.get("Content-Type", "")
                if "text/html" in content_type:
                    body: str = response.read(500).decode("utf-8", errors="replace")
                    raise ValueError(f"Drive returned HTML instead of an image; file_id={item['id']}, status={response.status}, body={body!r}")
                while chunk := response.read(1024 * 1024):
                    target.write(chunk)
            record: ImageRecord = inspect_image(temporary, item)
            temporary.rename(final)
            return record
        except urllib.error.HTTPError as error:
            body: str = error.read(500).decode("utf-8", errors="replace")
            print(json.dumps({"level": "warning", "event": "drive_http_error", "file_id": item["id"], "url": url,
                              "attempt": attempt, "status": error.code, "response_body": body}), flush=True)
            if attempt == 4:
                raise
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError, ValueError) as error:
            print(json.dumps({"level": "warning", "event": "drive_download_error", "file_id": item["id"], "url": url,
                              "attempt": attempt, "error_type": type(error).__name__, "error": str(error)}), flush=True)
            if attempt == 4:
                raise
        time.sleep(5 * attempt)
    raise RuntimeError(f"Download did not return a result for Drive file {item['id']}")


def duplicate_groups(records: list[ImageRecord], key: Literal["sha256", "rgb_sha256"]) -> list[list[str]]:
    """Return groups sharing a byte or decoded-pixel digest."""
    groups: dict[str, list[str]] = {}
    for record in records:
        value: str = record[key]
        groups.setdefault(value, []).append(record["image"])
    return sorted(sorted(names) for names in groups.values() if len(names) > 1)


def stage(manifest_path: Path, output: Path, workers: int) -> None:
    """Download exactly the manifest images and produce an explicit review queue."""
    manifest: Manifest = cast(Manifest, json.loads(manifest_path.read_text()))
    files: list[DriveFile] = manifest["files"]
    if workers < 1 or workers > 16 or len(files) != manifest["file_count"]:
        raise ValueError("Use 1–16 download workers and a complete source manifest")
    names: set[str] = {item["name"] for item in files}
    if (len(names) != len(files) or len({item["id"] for item in files}) != len(files)
            or sum(item["size"] for item in files) != manifest["total_bytes"]):
        raise ValueError("Source manifest contains duplicate filenames or an inconsistent byte count")
    for item in files:
        if (Path(item["name"]).name != item["name"] or item["mime_type"] != "image/png" or item["size"] <= 0
                or re.fullmatch(r"[A-Za-z0-9_-]+", item["id"]) is None
                or re.fullmatch(r"(.+)_(train|test)_imageID_\d+_GT_[0-6]_[0-6]_[0-6]\.png", item["name"]) is None):
            raise ValueError(f"Invalid image manifest entry: {item}")
    stored: Path = output / "drive-manifest.json"
    if output.exists() and not stored.exists():
        raise FileExistsError(f"Existing directory has no matching Drive manifest: {output}; choose a new directory")
    if stored.exists() and stored.read_bytes() != manifest_path.read_bytes():
        raise ValueError(f"The source manifest changed for {output}; choose a new dataset version")
    output.mkdir(parents=True, exist_ok=True)
    stored.write_bytes(manifest_path.read_bytes())
    images: Path = output / "images"
    images.mkdir(exist_ok=True)
    unexpected: set[str] = {path.name for path in images.iterdir()} - names - {f"{name}.part" for name in names}
    if unexpected:
        raise ValueError(f"Unexpected files in {images}: {sorted(unexpected)}")
    executor: ThreadPoolExecutor = ThreadPoolExecutor(max_workers=workers)
    records: list[ImageRecord] = []
    try:
        futures: list[Future[ImageRecord]] = [executor.submit(download_file, item, images) for item in files]
        for future in as_completed(futures):
            records.append(future.result())
            if len(records) % 100 == 0 or len(records) == len(files):
                print(json.dumps({"event": "download_progress", "complete": len(records), "total": len(files)}), flush=True)
    finally:
        executor.shutdown(wait=True, cancel_futures=True)
    ordered: list[ImageRecord] = sorted(records, key=lambda record: record["image"])
    (output / "image-manifest.json").write_text(json.dumps(ordered, indent=2) + "\n")
    queue: list[PendingAnnotation] = [{"image": record["image"], "sha256": record["sha256"],
        "capture_group": record["capture_group"], "source_scene_id": record["scene_id"],
        "filename_seat_labels": record["filename_seat_labels"], "annotation_status": "pending_review",
        "boxes": None, "split_assignment": "unassigned", "privacy_review": "pending"} for record in ordered]
    (output / "annotation-queue.jsonl").write_text("".join(json.dumps(row) + "\n" for row in queue))
    report: AuditReport = {"source_folder": manifest["source_folder"], "files": len(ordered),
        "bytes": sum(record["bytes"] for record in ordered),
        "capture_groups": dict(Counter(record["capture_group"] for record in ordered)),
        "image_sizes": dict(Counter(f"{record['width']}x{record['height']}" for record in ordered)),
        "filename_seat_label_counts": dict(Counter(str(label) for record in ordered for label in record["filename_seat_labels"])),
        "images_with_filename_label_4": sum(4 in record["filename_seat_labels"] for record in ordered),
        "byte_duplicate_groups": duplicate_groups(ordered, "sha256"),
        "pixel_duplicate_groups": duplicate_groups(ordered, "rgb_sha256"),
        "source_license_status": "not_provided_in_folder; confirm upstream provenance",
        "detector_annotations": "missing; queue entries are pending, not empty-image labels",
        "training_authorized": False, "status": "downloaded_and_verified; annotation_pending"}
    (output / "audit.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps({"event": "staging_complete", "files": len(ordered), "bytes": report["bytes"],
                      "byte_duplicate_groups": len(report["byte_duplicate_groups"]),
                      "pixel_duplicate_groups": len(report["pixel_duplicate_groups"]),
                      "training_authorized": False}), flush=True)


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit("Usage: stage_drive_images.py MANIFEST OUTPUT WORKERS")
    stage(Path(sys.argv[1]).resolve(strict=True), Path(sys.argv[2]).absolute(), int(sys.argv[3]))
