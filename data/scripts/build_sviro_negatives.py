"""Build a training pool of object-free front-view scenes from SVIRO vehicles.

Run: python build_sviro_negatives.py --vehicle NAME=RGB_ROOT,BOX_ROOT [--vehicle ...]
         --per-vehicle 150 [--occupied-share 0.8] [--seed 0] --output NEW_DIR

Each vehicle's RGB_ROOT and BOX_ROOT are its extracted SVIRO downloads
("Images - whole sceneries - RGB" and "Ground truth - Bounding boxes"). Only the
train split is read. A scene is kept only if it has no SVIRO class-4 box
("everyday object") and no 4 in its file-name seat code (GT_a_b_c), so it shows
people, child seats, infant seats or empty seats but nothing left behind. Each
kept image gets an empty label: the detector learns that people, worn clothes
and child seats are not items to report.

--occupied-share of the sample has at least one occupied seat (the hard cases);
the rest are empty cabins. The output is a train-pool.json pool, so
build_mixed_dataset.py --add NAME=NEW_DIR accepts it.

Never pass the test vehicle (the Lexus in vehicle-test-lexus-v1) here: the
script refuses vehicle names containing "lexus".

SVIRO is licensed CC BY-NC-SA 4.0 (non-commercial); report.json records this.
"""

import argparse
import hashlib
import json
import random
import re
import shutil
from pathlib import Path

SVIRO_OBJECT = 4


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--vehicle", required=True, action="append", help="NAME=RGB_ROOT,BOX_ROOT")
    parser.add_argument("--per-vehicle", type=int, default=150)
    parser.add_argument("--occupied-share", type=float, default=0.8)
    parser.add_argument("--seed", type=int, default=0)
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    rng = random.Random(args.seed)
    out = args.output.resolve()
    out.mkdir(parents=True, exist_ok=False)
    (out / "images").mkdir()
    (out / "labels").mkdir()
    rows, summary = [], {}
    for spec in args.vehicle:
        name, roots = spec.split("=", 1)
        if "lexus" in name.lower():
            raise SystemExit("the Lexus is the held-out test vehicle; do not train on it")
        rgb_root, box_root = (Path(p).resolve(strict=True) for p in roots.split(","))
        images = {p.stem: p for p in rgb_root.rglob("*.png") if "/train/" in p.as_posix()}
        occupied, empty, with_objects = [], [], 0
        for box_file in sorted(p for p in box_root.rglob("*.txt") if "/train/" in p.as_posix()):
            image = images.get(box_file.stem)
            if image is None:
                continue
            classes = {int(float(line.split(",")[0])) for line in box_file.read_text().splitlines() if line.strip()}
            gt = re.search(r"GT_(\d)_(\d)_(\d)", image.stem)
            seats = [int(g) for g in gt.groups()] if gt else None
            if SVIRO_OBJECT in classes or seats is None or SVIRO_OBJECT in seats:
                with_objects += 1
                continue
            (occupied if any(seats) else empty).append((image, seats))
        # Empty cabins are rare in SVIRO; fill any shortfall with occupied scenes.
        n_emp = min(len(empty), args.per_vehicle - round(args.per_vehicle * args.occupied_share))
        n_occ = min(len(occupied), args.per_vehicle - n_emp)
        picked = rng.sample(occupied, n_occ) + rng.sample(empty, n_emp)
        for image, seats in picked:
            stem = f"{name}_{image.stem}"
            image_out, label_out = out / "images" / f"{stem}.png", out / "labels" / f"{stem}.txt"
            shutil.copyfile(image, image_out)
            label_out.write_text("")
            rows.append({"image": f"images/{image_out.name}", "sha256": digest(image_out), "label": f"labels/{label_out.name}",
                         "label_sha256": digest(label_out), "vehicle": name, "sviro_split": "train", "sviro_seat_labels": seats,
                         "negative": True})
        summary[name] = {"train_scenes_with_objects_skipped": with_objects, "object_free_occupied": len(occupied),
                         "object_free_empty": len(empty), "picked_occupied": n_occ, "picked_empty": n_emp}
    (out / "train-pool.json").write_text(json.dumps(rows, indent=2) + "\n")
    report = {
        "role": "train_only; object-free SVIRO scenes (people, child seats, empty seats) as negatives",
        "source": "SVIRO (https://sviro.kl.dfki.de/download/), whole sceneries RGB + bounding boxes, train split",
        "license": "CC BY-NC-SA 4.0 (non-commercial; attribution; share-alike)",
        "images": len(rows), "vehicles": summary, "seed": args.seed, "occupied_share": args.occupied_share,
        "manifest_sha256": digest(out / "train-pool.json"),
    }
    (out / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
