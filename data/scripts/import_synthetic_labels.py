"""Attach the Drive synthetic ground-truth labels to a staged GenAI-Dataset copy.

Run: python import_synthetic_labels.py DATASET LABELS_ZIP
DATASET is a stage_drive_images.py output containing image-manifest.json.
LABELS_ZIP is Synthetic_labels.zip from the Drive "Labels" folder; its SHA-256 is pinned.

The archive holds, per image, 2D boxes, 3D boxes, an RGB element segmentation and
a pose file. 2D boxes are pixel x1,y1,x2,y2 in the image frame; an occupied infant
or child seat has one box for the occupant and one for the seat. Every box set is
checked against the filename seat codes. "everyday_object" boxes locate an object
but carry no category, so they cannot become detector-class labels without review.
Segmentation colours and pose files are extracted and hashed but not interpreted.
No training splits are made and training stays unauthorised.
"""

import hashlib
import json
import re
import sys
import tempfile
import zipfile
from collections import Counter
from pathlib import Path
from typing import Literal, TypedDict, cast

LABELS_ZIP_SHA256: str = "1a62dd2f00d9ab9e6940b72c958ba709f1e74bbabdbb4122a0ece94e9775312e"
LABELS_DRIVE_FILE: str = "https://drive.google.com/file/d/1UAJ02KZQz_T05n_h7ICHfInOK-VOj3FI/view"
BOX_CLASSES: dict[int, str] = {1: "infant", 2: "child", 3: "adult", 4: "everyday_object", 5: "infant_seat", 6: "child_seat"}
SEAT_FOR_OCCUPANT: dict[int, int] = {1: 5, 2: 6}
FOLDERS: dict[str, str] = {"boundingBoxes_wholeImage": ".txt", "boundingBoxes3D_wholeImage_orig": ".txt",
                           "element_segmentations_wholeImage": ".png", "pose_oneFile_wholeImage": "_pose.json"}
STEM: str = r"[A-Za-z0-9_]+?_(?:train|test)_imageID_\d+_GT_[0-6]_[0-6]_[0-6]"
MEMBER: re.Pattern[str] = re.compile(rf"Synthetic_labels/({'|'.join(FOLDERS)})/({STEM})(\.txt|\.png|_pose\.json)")
IGNORED: re.Pattern[str] = re.compile(r"__MACOSX/.*|(?:.*/)?\.DS_Store|Synthetic_labels/(?:[A-Za-z0-9_]+/)?")


class StagedImage(TypedDict):
    image: str
    sha256: str
    width: int
    height: int
    capture_group: str
    scene_id: int
    filename_seat_labels: list[int]


class Box(TypedDict):
    label: str
    source_class: int
    xyxy: list[int]


class LabelFile(TypedDict):
    path: str
    sha256: str


class GroundTruth(TypedDict):
    image: str
    sha256: str
    capture_group: str
    source_scene_id: int
    filename_seat_labels: list[int]
    boxes: list[Box]
    everyday_object_boxes: int
    files: dict[str, LabelFile]
    annotation_status: Literal["synthetic_ground_truth_imported"]
    item_category: Literal["unknown; everyday_object boxes need category review"]
    split_assignment: Literal["unassigned"]
    training_eligible: Literal[False]


def parse_boxes(text: str, image: StagedImage, name: str) -> list[Box]:
    """Parse class,x1,y1,x2,y2 rows and require agreement with the filename seat codes."""
    boxes: list[Box] = []
    for row in text.split():
        match: re.Match[str] | None = re.fullmatch(r"([1-6]),(\d+),(\d+),(\d+),(\d+)", row)
        if match is None:
            raise ValueError(f"{name}: unexpected 2D box row {row!r}")
        x1, y1, x2, y2 = (int(match[index]) for index in range(2, 6))
        if not (x1 < x2 <= image["width"] and y1 < y2 <= image["height"]):
            raise ValueError(f"{name}: box {row!r} is empty or outside {image['width']}x{image['height']}")
        boxes.append({"label": BOX_CLASSES[int(match[1])], "source_class": int(match[1]), "xyxy": [x1, y1, x2, y2]})
    expected: Counter[int] = Counter(code for code in image["filename_seat_labels"] if code)
    for occupant, seat in SEAT_FOR_OCCUPANT.items():
        expected[seat] += expected[occupant]
    if Counter(box["source_class"] for box in boxes) != expected:
        raise ValueError(f"{name}: box classes {[box['source_class'] for box in boxes]} disagree with "
                         f"filename seats {image['filename_seat_labels']}")
    return boxes


def import_labels(dataset: Path, archive: Path) -> None:
    """Verify the archive, extract only expected members and write per-image ground truth."""
    if hashlib.sha256(archive.read_bytes()).hexdigest() != LABELS_ZIP_SHA256:
        raise ValueError(f"Labels archive SHA-256 differs from the pinned Drive file: {archive}")
    images: list[StagedImage] = cast(list[StagedImage], json.loads((dataset / "image-manifest.json").read_text()))
    by_stem: dict[str, StagedImage] = {Path(image["image"]).stem: image for image in images}
    if len(by_stem) != len(images):
        raise ValueError("Duplicate image stems in image-manifest.json")
    output: Path = dataset / "synthetic-labels"
    if output.exists():
        raise FileExistsError(f"Label output already exists: {output}")
    members: dict[tuple[str, str], bytes] = {}
    with zipfile.ZipFile(archive) as source:
        for info in source.infolist():
            if IGNORED.fullmatch(info.filename):
                continue
            match: re.Match[str] | None = MEMBER.fullmatch(info.filename)
            if match is None or FOLDERS[match[1]] != match[3]:
                raise ValueError(f"Unexpected archive member: {info.filename}")
            if match[2] not in by_stem:
                raise ValueError(f"Label has no staged image: {info.filename}")
            key: tuple[str, str] = (match[1], match[2])
            if key in members:
                raise ValueError(f"Duplicate archive member: {info.filename}")
            members[key] = source.read(info)
    missing: list[str] = [f"{folder}/{stem}" for folder in FOLDERS for stem in by_stem if (folder, stem) not in members]
    if missing:
        raise ValueError(f"{len(missing)} staged images lack labels, e.g. {missing[:5]}")
    with tempfile.TemporaryDirectory(prefix=".synthetic-labels-", dir=dataset) as temporary:
        staging: Path = Path(temporary) / output.name
        staging.mkdir()
        for folder in FOLDERS:
            (staging / folder).mkdir()
        records: list[GroundTruth] = []
        for stem, image in sorted(by_stem.items(), key=lambda item: item[1]["image"]):
            files: dict[str, LabelFile] = {}
            for folder, suffix in FOLDERS.items():
                content: bytes = members[(folder, stem)]
                relative: str = f"synthetic-labels/{folder}/{stem}{suffix}"
                (staging / folder / f"{stem}{suffix}").write_bytes(content)
                files[folder] = {"path": relative, "sha256": hashlib.sha256(content).hexdigest()}
            json.loads(members[("pose_oneFile_wholeImage", stem)])
            boxes: list[Box] = parse_boxes(members[("boundingBoxes_wholeImage", stem)].decode("ascii"), image, stem)
            records.append({"image": image["image"], "sha256": image["sha256"], "capture_group": image["capture_group"],
                "source_scene_id": image["scene_id"], "filename_seat_labels": image["filename_seat_labels"], "boxes": boxes,
                "everyday_object_boxes": sum(box["label"] == "everyday_object" for box in boxes), "files": files,
                "annotation_status": "synthetic_ground_truth_imported",
                "item_category": "unknown; everyday_object boxes need category review",
                "split_assignment": "unassigned", "training_eligible": False})
        (staging / "ground-truth.jsonl").write_text("".join(json.dumps(record) + "\n" for record in records))
        report: dict[str, object] = {"labels_archive": LABELS_DRIVE_FILE, "labels_archive_sha256": LABELS_ZIP_SHA256,
            "images": len(records), "box_counts": dict(Counter(box["label"] for record in records for box in record["boxes"])),
            "images_with_everyday_object": sum(record["everyday_object_boxes"] > 0 for record in records),
            "box_format": "pixel x1,y1,x2,y2 in the source image frame",
            "filename_agreement": "all images; occupied infant/child seats add a seat box",
            "segmentation_colours": "not interpreted; legend not provided", "pose": "extracted; not interpreted",
            "source_license_status": "not_provided_in_folder; confirm upstream provenance",
            "training_authorized": False, "status": "synthetic_ground_truth_imported; category_review_pending"}
        (staging / "audit.json").write_text(json.dumps(report, indent=2) + "\n")
        staging.rename(output)
    print(json.dumps({"event": "synthetic_labels_imported", **report}), flush=True)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: import_synthetic_labels.py DATASET LABELS_ZIP")
    import_labels(Path(sys.argv[1]).resolve(strict=True), Path(sys.argv[2]).resolve(strict=True))
