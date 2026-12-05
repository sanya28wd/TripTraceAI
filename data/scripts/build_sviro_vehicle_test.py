"""Build a vehicle-held-out front-view test set from one SVIRO vehicle.

Run: python build_sviro_vehicle_test.py --images RGB_ROOT --boxes BOX_ROOT --vehicle lexus-gs-f
         [--split test_with_labels] --output NEW_DIR

RGB_ROOT and BOX_ROOT are the extracted SVIRO downloads for one vehicle
("Images - whole sceneries - RGB" and "Ground truth - Bounding boxes"). Box
files are "class,x1,y1,x2,y2" lines; SVIRO class 4 is "everyday object". Those
boxes become the targets. People, child seats and infant seats are not labelled,
so a detection on a person (for example their clothes) counts as a false alarm,
which is what a left-behind-item detector should be tested on.

SVIRO's everyday objects have no finer category, so the labels are written with
a placeholder class and report.json says labels_class_agnostic: true;
evaluate_detector.py then requires --class-agnostic. A later review round can
add categories. The output has test-set.json (no train-pool.json), so
build_mixed_dataset.py cannot use it for training.

SVIRO is licensed CC BY-NC-SA 4.0 (non-commercial); report.json records this.
"""

import argparse
import hashlib
import json
import re
import shutil
from pathlib import Path

from PIL import Image

SVIRO_OBJECT = 4
SVIRO_CLASSES = {0: "empty", 1: "infant seat", 2: "child seat", 3: "person", 4: "everyday object",
                 5: "infant in infant seat", 6: "child in child seat"}


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--images", required=True, type=Path)
    parser.add_argument("--boxes", required=True, type=Path)
    parser.add_argument("--vehicle", required=True)
    parser.add_argument("--split", default="test_with_labels")
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    images = {p.stem: p for p in args.images.resolve(strict=True).rglob("*")
              if p.suffix.lower() in (".png", ".jpg") and f"/{args.split}/" in p.as_posix()}
    box_files = sorted(p for p in args.boxes.resolve(strict=True).rglob("*.txt") if f"/{args.split}/" in p.as_posix())
    if not box_files:
        raise SystemExit(f"no box files for split {args.split}")
    out = args.output.resolve()
    out.mkdir(parents=True, exist_ok=False)
    (out / "images").mkdir()
    (out / "labels").mkdir()
    rows, missing, scene_counts = [], [], {"with_objects": 0, "without_objects": 0}
    other_boxes: dict[str, int] = {}
    for box_file in box_files:
        image = images.get(box_file.stem)
        if image is None:
            missing.append(box_file.stem)
            continue
        with Image.open(image) as im:
            w, h = im.size
        yolo = []
        for line in box_file.read_text().split("\n"):
            if not line.strip():
                continue
            c, x1, y1, x2, y2 = (int(float(v)) for v in line.split(","))
            if c != SVIRO_OBJECT:
                other_boxes[SVIRO_CLASSES.get(c, str(c))] = other_boxes.get(SVIRO_CLASSES.get(c, str(c)), 0) + 1
                continue
            x1, x2 = max(0, min(x1, x2)), min(w, max(x1, x2))
            y1, y2 = max(0, min(y1, y2)), min(h, max(y1, y2))
            if x2 - x1 < 2 or y2 - y1 < 2:
                continue
            # Class 0 is a placeholder: categories are not reviewed (labels_class_agnostic).
            yolo.append(f"0 {(x1 + x2) / 2 / w:.6f} {(y1 + y2) / 2 / h:.6f} {(x2 - x1) / w:.6f} {(y2 - y1) / h:.6f}")
        scene_counts["with_objects" if yolo else "without_objects"] += 1
        image_out = out / "images" / image.name
        label_out = out / "labels" / (image.stem + ".txt")
        shutil.copyfile(image, image_out)
        label_out.write_text("".join(y + "\n" for y in yolo))
        gt = re.search(r"GT_(\d)_(\d)_(\d)", image.stem)
        rows.append({"image": f"images/{image_out.name}", "sha256": digest(image_out), "label": f"labels/{label_out.name}",
                     "label_sha256": digest(label_out), "vehicle": args.vehicle, "sviro_split": args.split,
                     "sviro_seat_labels": [int(g) for g in gt.groups()] if gt else None, "objects": len(yolo)})
    if missing:
        raise SystemExit(f"{len(missing)} box files have no image, e.g. {missing[:3]}")
    (out / "test-set.json").write_text(json.dumps(rows, indent=2) + "\n")
    report = {
        "role": "test_only; never train on these; vehicle-held-out front-view evaluation",
        "source": "SVIRO (https://sviro.kl.dfki.de/download/), whole sceneries RGB + bounding boxes",
        "license": "CC BY-NC-SA 4.0 (non-commercial; attribution; share-alike)",
        "vehicle": args.vehicle, "sviro_split": args.split, "images": len(rows), "object_boxes": sum(r["objects"] for r in rows),
        "scenes": scene_counts, "unlabelled_non_target_boxes": other_boxes, "labels_class_agnostic": True,
        "target": "SVIRO class 4 (everyday object); placeholder class 0 in labels",
        "manifest_sha256": digest(out / "test-set.json"),
    }
    (out / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
