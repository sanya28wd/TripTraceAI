"""Add extra training images to the card-free LeftInCAR dataset without touching validation.

Run: python build_mixed_dataset.py --base DATASET --add NAME=SOURCE [--add ...] [--base-repeat K] --output NEW_DIR

DATASET is the verified 543/105 card-free dataset. Each SOURCE is either a synthetic
render output (images/*.jpg with matching labels/*.txt) or a merged review pool
(train-pool.json from data/scripts/merge_reviews.py). Both use the same nine-class
order as the base. Extra images join training only; the 105 real validation images
and their manifest are copied unchanged. Files are hard-linked when possible and
renamed NAME__FILE so sources cannot collide. --base-repeat K lists every real
training image K times (extra copies are hard links named realK__FILE) so a large
synthetic set does not swamp the real images. mix.json records what was added and
the real share of training.
"""

import argparse
import json
import math
import os
import re
import shutil
from collections import Counter
from pathlib import Path

from training_dataset import NAMES, digest, verify_dataset


def link(source: Path, destination: Path) -> None:
    try:
        os.link(source, destination)
    except OSError:
        shutil.copyfile(source, destination)


def check_label(path: Path) -> Counter[str]:
    counts: Counter[str] = Counter()
    for number, line in enumerate(path.read_text().splitlines(), 1):
        fields: list[str] = line.split()
        if len(fields) != 5 or not fields[0].isdigit() or not 0 <= int(fields[0]) < len(NAMES):
            raise ValueError(f"{path}:{number}: expected a class ID 0–8 and four YOLO coordinates")
        values: list[float] = [float(value) for value in fields[1:]]
        if any(not math.isfinite(value) or not 0 <= value <= 1 for value in values) or min(values[2:]) <= 0:
            raise ValueError(f"{path}:{number}: invalid normalized YOLO box")
        counts[NAMES[int(fields[0])]] += 1
    return counts


def source_pairs(source: Path) -> list[tuple[Path, Path]]:
    """Return (image, label) pairs from a review pool or a render output."""
    pool: Path = source / "train-pool.json"
    if pool.is_file():
        pairs: list[tuple[Path, Path]] = []
        for row in json.loads(pool.read_text()):
            image, label = source / row["image"], source / row["label"]
            if digest(image) != row["sha256"] or digest(label) != row["label_sha256"]:
                raise ValueError(f"{source}: hash mismatch for {row['image']}")
            pairs.append((image, label))
        return pairs
    images: list[Path] = sorted((source / "images").glob("*.jpg"))
    if not images:
        raise ValueError(f"{source}: no train-pool.json and no images/*.jpg")
    pairs = [(image, source / "labels" / (image.stem + ".txt")) for image in images]
    missing: list[str] = [label.name for _, label in pairs if not label.is_file()]
    if missing:
        raise ValueError(f"{source}: {len(missing)} images have no label file, e.g. {missing[:3]}")
    return pairs


def build(base: Path, additions: list[tuple[str, Path]], output: Path, base_repeat: int = 1) -> None:
    hashes: dict[str, str] = verify_dataset(base)
    output.mkdir(parents=True, exist_ok=False)
    for kind in ("images", "labels"):
        for split in ("train", "val"):
            (output / kind / split).mkdir(parents=True)
            for item in sorted((base / kind / split).iterdir()):
                link(item, output / kind / split / item.name)
    for name in ("data.yaml", "source-to-local-class-id.json", "validation.json"):
        shutil.copyfile(base / name, output / name)
    rows: list[dict[str, str]] = json.loads((base / "train.json").read_text())
    real_rows: list[dict[str, str]] = list(rows)
    for copy in range(2, base_repeat + 1):
        for row in real_rows:
            image_name, label_name = Path(row["image"]).name, Path(row["label"]).name
            link(output / "images" / "train" / image_name, output / "images" / "train" / f"real{copy}__{image_name}")
            link(output / "labels" / "train" / label_name, output / "labels" / "train" / f"real{copy}__{label_name}")
            rows.append({**row, "image": f"images/real{copy}__{image_name}", "label": f"labels/train/real{copy}__{label_name}"})
    real_count: int = len(rows)
    sources: list[dict[str, object]] = []
    for name, source in additions:
        boxes: Counter[str] = Counter()
        pairs: list[tuple[Path, Path]] = source_pairs(source)
        for image, label in pairs:
            stem: str = f"{name}__{image.stem}"
            image_out: Path = output / "images" / "train" / (stem + image.suffix)
            label_out: Path = output / "labels" / "train" / (stem + ".txt")
            if image_out.exists() or label_out.exists():
                raise ValueError(f"Duplicate output name: {stem}")
            boxes += check_label(label)
            link(image, image_out)
            link(label, label_out)
            rows.append({"image": f"images/{image_out.name}", "sha256": digest(image_out), "capture_session": f"added:{name}",
                         "label": f"labels/train/{label_out.name}", "label_sha256": digest(label_out)})
        sources.append({"name": name, "path": str(source), "images": len(pairs),
                        "empty_images": sum(not label.read_text().strip() for _, label in pairs), "boxes": dict(boxes)})
    (output / "train.json").write_text(json.dumps(rows, indent=2) + "\n")
    mix: dict[str, object] = {"base": str(base), "base_sha256": hashes, "train_images": len(rows),
                              "validation_images": 105, "base_repeat": base_repeat,
                              "real_share": round(real_count / len(rows), 3), "sources": sources}
    (output / "mix.json").write_text(json.dumps(mix, indent=2) + "\n")
    verify_dataset(output)
    print(json.dumps({"event": "mixed_dataset_built", "output": str(output), "train_images": len(rows),
                      "real_share": mix["real_share"], "sources": sources}, indent=1), flush=True)


def main() -> None:
    parser: argparse.ArgumentParser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--base", required=True, type=Path)
    parser.add_argument("--add", required=True, action="append", help="NAME=SOURCE; NAME uses letters, digits, - or _")
    parser.add_argument("--base-repeat", type=int, default=1, help="list each real training image this many times (default 1)")
    parser.add_argument("--output", required=True, type=Path)
    args: argparse.Namespace = parser.parse_args()
    additions: list[tuple[str, Path]] = []
    for item in args.add:
        name, _, path = item.partition("=")
        if re.fullmatch(r"[A-Za-z0-9_-]+", name) is None or not path or name in {n for n, _ in additions}:
            raise ValueError(f"--add needs a unique NAME=SOURCE: {item}")
        additions.append((name, Path(path).resolve(strict=True)))
    if not 1 <= args.base_repeat <= 20:
        raise ValueError("--base-repeat must be between 1 and 20")
    build(args.base.resolve(strict=True), additions, args.output.resolve(), args.base_repeat)


if __name__ == "__main__":
    main()
