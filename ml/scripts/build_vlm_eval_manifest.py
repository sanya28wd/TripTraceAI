"""Select a VLM pilot manifest scored against the imported synthetic ground truth.

Run: python build_vlm_eval_manifest.py DATASET OUTPUT_JSON WITH_OBJECT WITHOUT_OBJECT SEED
DATASET must contain image-manifest.json and synthetic-labels/ground-truth.jsonl.
Images are drawn round-robin across capture groups so no single group dominates.
Images without an everyday-object box measure invented objects; they are not
verified empty cabins, because worn items and seat contents are not labelled.
The VLM never sees the ground truth: it is used only by the evaluation step.
Standard library only.
"""

import json
import random
import sys
from pathlib import Path
from typing import TypedDict, cast


class StagedImage(TypedDict):
    image: str
    sha256: str
    width: int
    height: int
    capture_group: str
    scene_id: int
    filename_seat_labels: list[int]


def spread(rows: list[StagedImage], count: int, generator: random.Random) -> list[StagedImage]:
    """Shuffle within each capture group, then take one per group in turn."""
    groups: dict[str, list[StagedImage]] = {}
    for row in rows:
        groups.setdefault(row["capture_group"], []).append(row)
    for members in groups.values():
        generator.shuffle(members)
    order: list[str] = sorted(groups)
    chosen: list[StagedImage] = []
    while len(chosen) < count:
        for group in order:
            if groups[group] and len(chosen) < count:
                chosen.append(groups[group].pop())
    return chosen


def build(dataset: Path, output: Path, with_object: int, without_object: int, seed: int) -> None:
    if not 1 <= with_object + without_object <= 32 or with_object < 1 or without_object < 0:
        raise ValueError("Select 1–32 images in total, at least one with an everyday-object box")
    images: list[StagedImage] = cast(list[StagedImage], json.loads((dataset / "image-manifest.json").read_text()))
    truth: dict[str, int] = {}
    for line in (dataset / "synthetic-labels" / "ground-truth.jsonl").read_text().splitlines():
        record: dict[str, object] = json.loads(line)
        truth[cast(str, record["image"])] = cast(int, record["everyday_object_boxes"])
    if set(truth) != {image["image"] for image in images}:
        raise ValueError("Ground truth and image manifest cover different images; re-run the import")
    positives: list[StagedImage] = [image for image in images if truth[image["image"]] > 0]
    negatives: list[StagedImage] = [image for image in images if truth[image["image"]] == 0]
    if with_object > len(positives) or without_object > len(negatives):
        raise ValueError(f"Only {len(positives)} images with and {len(negatives)} without an object box")
    generator: random.Random = random.Random(seed)
    chosen: list[StagedImage] = spread(positives, with_object, generator) + spread(negatives, without_object, generator)
    rows: list[StagedImage] = [{"image": row["image"], "sha256": row["sha256"], "width": row["width"],
        "height": row["height"], "capture_group": row["capture_group"], "scene_id": row["scene_id"],
        "filename_seat_labels": row["filename_seat_labels"]} for row in sorted(chosen, key=lambda row: row["image"])]
    with output.open("x") as stream:
        stream.write(json.dumps(rows, indent=2) + "\n")
    print(json.dumps({"event": "vlm_eval_manifest_written", "output": str(output), "images": len(rows),
                      "with_everyday_object": with_object, "without_everyday_object": without_object, "seed": seed}))


if __name__ == "__main__":
    if len(sys.argv) != 6:
        raise SystemExit("Usage: build_vlm_eval_manifest.py DATASET OUTPUT_JSON WITH_OBJECT WITHOUT_OBJECT SEED")
    build(Path(sys.argv[1]).resolve(strict=True), Path(sys.argv[2]).absolute(),
          int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5]))
