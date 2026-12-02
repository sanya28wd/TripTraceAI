"""Build a nine-class local YOLO dataset from the reviewed LeftInCAR v1 development images.

Run: uv run --project data python data/scripts/build_card_free_leftincar.py SOURCE OUTPUT
OUTPUT must be a new directory. The frozen holdout retains the original class IDs.
"""

import json
import sys
import tempfile
from pathlib import Path

from audit_leftincar import SOURCE_CLASSES, Box, checksum, read_boxes, validate_source_classes
from build_leftincar_splits import (
    CARD_CLASS_ID,
    FrozenRow,
    SplitRow,
    development_splits,
    frozen_rows,
    materialize_row,
    verify_partitions,
)

ACTIVE_CLASSES: tuple[str, ...] = tuple(name for name in SOURCE_CLASSES if name != "card")
LOCAL_IDS: dict[int, int] = {SOURCE_CLASSES.index(name): index for index, name in enumerate(ACTIVE_CLASSES)}


def materialize_card_free(source: Path, output: Path, split: str, row: FrozenRow) -> SplitRow:
    entry: SplitRow = materialize_row(source, output, split, row)
    label: Path = output / entry["label"]
    rewritten: list[str] = []
    for line in label.read_text().splitlines():
        source_id, coordinates = line.split(maxsplit=1)
        rewritten.append(f"{LOCAL_IDS[int(source_id)]} {coordinates}\n")
    label.write_text("".join(rewritten))
    expected: list[Box] = [Box(**(box | {"class_id": LOCAL_IDS[box["class_id"]]}))
                           for box in row["source"]["boxes"]]
    if read_boxes(label) != expected:
        raise ValueError(f"{label}: remapping changed YOLO box coordinates or class order")
    return SplitRow(**(entry | {"label_sha256": checksum(label)}))


def build(source: Path, output: Path) -> None:
    if output.exists() or output.is_symlink():
        raise FileExistsError(f"Output already exists: {output}; choose a new directory")
    validate_source_classes(source)
    development: list[FrozenRow] = frozen_rows("development")
    if any(box["class_id"] == CARD_CLASS_ID for row in development for box in row["source"]["boxes"]):
        raise ValueError("Frozen development data contains card annotations; review the source split")
    train, validation = development_splits(development)
    verify_partitions({"train": train, "validation": validation, "held_out": frozen_rows("held_out")})

    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent) as temporary:
        staged: Path = Path(temporary) / "dataset"
        for name, folder, rows in (("train", "train", train), ("validation", "val", validation)):
            (staged / "images" / folder).mkdir(parents=True)
            (staged / "labels" / folder).mkdir(parents=True)
            entries: list[SplitRow] = [materialize_card_free(source, staged, folder, row)
                                       for row in sorted(rows, key=lambda row: row["source"]["image"])]
            (staged / f"{name}.json").write_text(json.dumps(entries, indent=2) + "\n")

        (staged / "data.yaml").write_text(
            f"train: images/train\nval: images/val\nnc: {len(ACTIVE_CLASSES)}\nnames: {json.dumps(ACTIVE_CLASSES)}\n"
        )
        (staged / "source-to-local-class-id.json").write_text(json.dumps(LOCAL_IDS, indent=2) + "\n")
        staged.rename(output)

    print(f"Train: {len(train)} images. Validation: {len(validation)} images. Classes: {len(ACTIVE_CLASSES)}.")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: build_card_free_leftincar.py SOURCE OUTPUT (new directory)")
    build(Path(sys.argv[1]).resolve(strict=True), Path(sys.argv[2]).absolute())
