"""Split a merged review pool into a training pool and a front-view test set.

Run: python split_reviewed_pool.py --pool POOL --holdout-object KEY [--holdout-object ...]
         --train-output NEW_DIR --test-output NEW_DIR

POOL comes from merge_reviews.py. The same physical object recurs across many
scenes, so the split is by object (the pool's "object" key): every image of a
held-out object goes to the test set and none to training, which makes the test
ask "does the model find a bag it has never seen?". A frame never contains two
objects, and the script refuses to run if a capture frame or image hash would
end up on both sides.

The training side keeps the train-pool.json layout, so build_mixed_dataset.py
accepts it. The test side is written as test-set.json (no train-pool.json), so
build_mixed_dataset.py cannot add it to training by mistake.
"""

import argparse
import hashlib
import json
import shutil
from collections import Counter
from pathlib import Path


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def write_part(pool: Path, rows: list[dict], output: Path, manifest_name: str, role: str, extra: dict) -> dict:
    output.mkdir(parents=True, exist_ok=False)
    (output / "images").mkdir()
    (output / "labels").mkdir()
    for row in rows:
        for key, hash_key in (("image", "sha256"), ("label", "label_sha256")):
            source = pool / row[key]
            if digest(source) != row[hash_key]:
                raise ValueError(f"hash mismatch: {source}")
            shutil.copyfile(source, output / row[key])
    (output / manifest_name).write_text(json.dumps(rows, indent=2) + "\n")
    shutil.copyfile(pool / "classes.json", output / "classes.json")
    names = json.loads((pool / "classes.json").read_text())
    keep = {row["object"] for row in rows}
    if (pool / "objects.jsonl").is_file():
        lines = [line for line in (pool / "objects.jsonl").read_text().splitlines()
                 if line.strip() and json.loads(line).get("object") in keep]
        (output / "objects.jsonl").write_text("".join(line + "\n" for line in lines))
    boxes: Counter[str] = Counter()
    for row in rows:
        for line in (output / row["label"]).read_text().splitlines():
            boxes[names[int(line.split()[0])]] += 1
    report = {"role": role, "source_pool": str(pool), "source_manifest_sha256": digest(pool / "train-pool.json"),
              "images": len(rows), "negative_images": sum(bool(r["negative"]) for r in rows), "boxes": dict(boxes),
              "objects": sorted(keep), "manifest": manifest_name, "manifest_sha256": digest(output / manifest_name), **extra}
    (output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    return report


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--pool", required=True, type=Path)
    parser.add_argument("--holdout-object", required=True, action="append", help="object key from train-pool.json")
    parser.add_argument("--train-output", required=True, type=Path)
    parser.add_argument("--test-output", required=True, type=Path)
    args = parser.parse_args()
    pool = args.pool.resolve(strict=True)
    rows: list[dict] = json.loads((pool / "train-pool.json").read_text())
    objects = {row["object"] for row in rows}
    unknown = sorted(set(args.holdout_object) - objects)
    if unknown:
        raise ValueError(f"unknown object keys {unknown}; pool has {sorted(objects)}")
    held = set(args.holdout_object)
    test = [row for row in rows if row["object"] in held]
    train = [row for row in rows if row["object"] not in held]
    for key in (lambda r: r["sha256"], lambda r: (r["capture_session"], r["source_scene_id"])):
        overlap = {key(r) for r in test} & {key(r) for r in train}
        if overlap:
            raise ValueError(f"{len(overlap)} frames or images would be on both sides, e.g. {sorted(map(str, overlap))[:3]}")
    split = {"split_by": "object", "held_out_objects": sorted(held)}
    train_report = write_part(pool, train, args.train_output.resolve(), "train-pool.json",
                              "train_only; front-view objects not in the test set", split)
    test_report = write_part(pool, test, args.test_output.resolve(), "test-set.json",
                             "test_only; never train on these; front-view (windscreen camera) evaluation", split)
    print(json.dumps({"train": {k: train_report[k] for k in ("images", "negative_images", "boxes")},
                      "test": {k: test_report[k] for k in ("images", "negative_images", "boxes", "objects")}}, indent=1))


if __name__ == "__main__":
    main()
