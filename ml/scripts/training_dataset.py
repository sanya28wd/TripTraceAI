"""Integrity checks and a hard-linked loader layout for the card-free training dataset."""

import hashlib
import json
import math
from pathlib import Path
from typing import TypedDict, cast

import yaml


class SplitRow(TypedDict):
    image: str
    sha256: str
    label: str
    label_sha256: str
    capture_session: str

NAMES: list[str] = ["smartphone", "laptop", "suitcase", "wallet", "backpack", "clothing", "keys", "glasses", "handbag"]
BASE_TRAIN_SHA256: str = "105711978d3f5bdea29f38f398edbb9d1551b8d09f2a2ebf977bae64b55b91b3"
BASE_VALIDATION_SHA256: str = "51fb91c330f2e7b3607911edc340e7398db857b45c099e5a526c73fe0a2bb416"


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()

def verify_dataset(dataset: Path) -> dict[str, str]:
    """Verify every training and validation image and label against its manifest.

    A dataset from build_mixed_dataset.py adds training images (recorded in mix.json);
    its validation manifest must still be the pinned 105-image real set.
    """
    names: list[str] = NAMES
    train_count: int = 543
    if (dataset / "mix.json").is_file():
        mix: dict[str, object] = json.loads((dataset / "mix.json").read_text())
        base: dict[str, str] = cast(dict[str, str], mix["base_sha256"])
        if base.get("train.json") != BASE_TRAIN_SHA256 or base.get("validation.json") != BASE_VALIDATION_SHA256:
            raise ValueError(f"{dataset}: mix.json was not built from the approved 543/105 card-free dataset")
        train_count = cast(int, mix["train_images"])
        if train_count < 543:
            raise ValueError(f"{dataset}: a mixed dataset must keep all 543 real training images")
    if digest(dataset / "validation.json") != BASE_VALIDATION_SHA256:
        raise ValueError(f"{dataset}: validation.json differs from the pinned 105-image real validation set")
    schema: object = yaml.safe_load((dataset / "data.yaml").read_text())
    if schema != {"train": "images/train", "val": "images/val", "nc": 9, "names": names}:
        raise ValueError(f"{dataset / 'data.yaml'}: expected the nine-class card-free schema from the dataset builder")
    mapping: object = json.loads((dataset / "source-to-local-class-id.json").read_text())
    if mapping != {str(source_id): local_id for local_id, source_id in enumerate((0, 1, 3, 4, 5, 6, 7, 8, 9))}:
        raise ValueError(f"{dataset}: source-to-local class mapping differs from the approved card-free mapping")
    hashes: dict[str, str] = {}
    seen_hashes: set[str] = set()
    seen_sessions: set[str] = set()
    for manifest_name, image_split, expected_count in (("train.json", "train", train_count), ("validation.json", "val", 105)):
        manifest: Path = dataset / manifest_name
        rows: list[SplitRow] = json.loads(manifest.read_text())
        if len(rows) != expected_count:
            raise ValueError(f"{manifest}: expected {expected_count} rows, got {len(rows)}")
        expected_images: set[str] = set()
        expected_labels: set[str] = set()
        split_hashes: set[str] = set()
        sessions: set[str] = set()
        for row in rows:
            image: Path = dataset / "images" / image_split / Path(row["image"]).name
            label: Path = dataset / row["label"]
            if label.parent != dataset / "labels" / image_split:
                raise ValueError(f"Unexpected label path: {label}")
            if image.name in expected_images or label.name in expected_labels:
                raise ValueError(f"Duplicate image or label in {manifest}: {image.name}, {label.name}")
            expected_images.add(image.name)
            expected_labels.add(label.name)
            split_hashes.add(row["sha256"])
            sessions.add(row["capture_session"])
            for path, expected in ((image, row["sha256"]), (label, row["label_sha256"])):
                if digest(path) != expected:
                    raise ValueError(f"SHA-256 mismatch: {path}")
            for line_number, line in enumerate(label.read_text().splitlines(), 1):
                fields: list[str] = line.split()
                if len(fields) != 5 or not fields[0].isdigit() or not 0 <= int(fields[0]) < 9:
                    raise ValueError(f"{label}:{line_number}: expected a class ID 0–8 and four YOLO coordinates")
                coordinates: list[float] = [float(value) for value in fields[1:]]
                if any(not math.isfinite(value) or not 0 <= value <= 1 for value in coordinates) or min(coordinates[2:]) <= 0:
                    raise ValueError(f"{label}:{line_number}: invalid normalized YOLO box: {coordinates}")
        for folder, expected in ((dataset / "images" / image_split, expected_images), (dataset / "labels" / image_split, expected_labels)):
            actual: set[str] = {path.name for path in folder.iterdir() if path.is_file()}
            if actual != expected:
                raise ValueError(f"Unexpected or missing files in {folder}: {sorted(actual ^ expected)}")
        hashes[manifest_name] = digest(manifest)
        if seen_hashes & split_hashes or seen_sessions & sessions:
            raise ValueError(f"{manifest}: image bytes or capture sessions overlap across training and validation")
        seen_hashes.update(split_hashes)
        seen_sessions.update(sessions)
    hashes["data.yaml"] = digest(dataset / "data.yaml")
    hashes["source-to-local-class-id.json"] = digest(dataset / "source-to-local-class-id.json")
    return hashes

def create_training_layout(dataset: Path, output: Path) -> Path:
    """Create RF-DETR's layout with hard links and explicit paths inside its root."""
    if dataset.stat().st_dev != output.stat().st_dev:
        raise ValueError("Dataset and output must share a filesystem for the RF-DETR hard-link layout")
    layout: Path = output / "dataset-layout"
    for split in ("train", "val"):
        for kind in ("images", "labels"):
            destination: Path = layout / split / kind
            destination.mkdir(parents=True)
            for source in sorted((dataset / kind / split).iterdir()):
                (destination / source.name).hardlink_to(source)
    schema: dict[str, object] = cast(dict[str, object], yaml.safe_load((dataset / "data.yaml").read_text()))
    (layout / "data.yaml").write_text(yaml.safe_dump({**schema, "train": "train/images", "val": "val/images"}, sort_keys=False))
    return layout
