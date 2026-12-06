"""Score a trained RF-DETR checkpoint on a held-out image set (COCO mAP plus simple counts).

Run: python evaluate_detector.py --checkpoint RUN/checkpoint_best_ema.pth --test-set DIR --output RESULT.json
     python evaluate_detector.py --checkpoint ... --dataset DATASET --split val --output RESULT.json

--test-set DIR is a front-view test set from data/scripts/split_reviewed_pool.py
(test-set.json with images/ and labels/). --dataset/--split scores a dataset
split in the training layout (images/val, labels/val); scoring the real
validation split this way should reproduce the training log's numbers, which
checks this script. Labels are YOLO files in the nine-class order of
training_dataset.NAMES. Runs on CUDA when present, otherwise on CPU.

--class-agnostic ignores classes: a box counts as found when any detection of
any of the nine classes overlaps it. Use it for test sets whose objects have no
reviewed category yet (their report.json says labels_class_agnostic: true, and
then the flag is required). False positives are still broken down by the
predicted class.
"""

import argparse
import contextlib
import hashlib
import io
import json
from pathlib import Path

import numpy as np
import torch
from PIL import Image
from pycocotools.coco import COCO
from pycocotools.cocoeval import COCOeval
from rfdetr import RFDETRMedium, RFDETRSmall

from training_dataset import NAMES


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load_items(args: argparse.Namespace) -> list[tuple[Path, Path]]:
    if args.test_set:
        root = args.test_set.resolve(strict=True)
        rows = json.loads((root / "test-set.json").read_text())
        items = []
        for row in rows:
            image, label = root / row["image"], root / row["label"]
            if digest(image) != row["sha256"] or digest(label) != row["label_sha256"]:
                raise ValueError(f"hash mismatch for {row['image']}")
            items.append((image, label))
        return items
    root = args.dataset.resolve(strict=True)
    images = sorted(p for p in (root / "images" / args.split).iterdir() if p.is_file())
    return [(p, root / "labels" / args.split / (p.stem + ".txt")) for p in images]


def iou(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    lt = np.maximum(a[:, None, :2], b[None, :, :2])
    rb = np.minimum(a[:, None, 2:], b[None, :, 2:])
    inter = np.clip(rb - lt, 0, None).prod(2)
    area = lambda x: (x[:, 2] - x[:, 0]) * (x[:, 3] - x[:, 1])  # noqa: E731
    return inter / (area(a)[:, None] + area(b)[None] - inter + 1e-9)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--checkpoint", required=True, type=Path)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--test-set", type=Path)
    source.add_argument("--dataset", type=Path)
    parser.add_argument("--split", default="val")
    parser.add_argument("--resolution", type=int, default=704)
    parser.add_argument("--model", choices=["small", "medium"], default="small", help="RF-DETR size the checkpoint was trained with")
    parser.add_argument("--confidence", type=float, default=0.5, help="threshold for the simple counts (mAP uses all)")
    parser.add_argument("--class-agnostic", action="store_true", help="score object found / not found, ignoring class")
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--save-predictions", type=Path, help="also write per-image ground truth and detections (score >= 0.05) as JSON lines")
    args = parser.parse_args()
    if args.test_set and (args.test_set / "report.json").is_file():
        if json.loads((args.test_set / "report.json").read_text()).get("labels_class_agnostic") and not args.class_agnostic:
            raise SystemExit("this test set has no reviewed categories: pass --class-agnostic")
    agnostic = args.class_agnostic

    device = "cuda" if torch.cuda.is_available() else "cpu"
    model_class = {"small": RFDETRSmall, "medium": RFDETRMedium}[args.model]
    model = model_class(resolution=args.resolution, device=device, pretrain_weights=str(args.checkpoint.resolve(strict=True)))
    items = load_items(args)

    gt = {"images": [], "annotations": [], "categories": [{"id": i + 1, "name": n} for i, n in enumerate(NAMES)]}
    detections, per_image, saved = [], [], []
    for image_id, (image_path, label_path) in enumerate(items, 1):
        image = Image.open(image_path).convert("RGB")
        w, h = image.size
        gt["images"].append({"id": image_id, "file_name": image_path.name, "width": w, "height": h})
        boxes, classes = [], []
        for line in label_path.read_text().splitlines():
            c, x, y, bw, bh = line.split()
            x0, y0 = (float(x) - float(bw) / 2) * w, (float(y) - float(bh) / 2) * h
            boxes.append([x0, y0, x0 + float(bw) * w, y0 + float(bh) * h])
            classes.append(int(c))
            gt["annotations"].append({"id": len(gt["annotations"]) + 1, "image_id": image_id, "category_id": 1 if agnostic else int(c) + 1,
                                      "bbox": [x0, y0, float(bw) * w, float(bh) * h], "area": float(bw) * w * float(bh) * h, "iscrowd": 0})
        pred = model.predict(image, threshold=0.001)
        for box, score, cls in zip(pred.xyxy, pred.confidence, pred.class_id):
            if not 0 <= int(cls) < len(NAMES):
                continue
            detections.append({"image_id": image_id, "category_id": 1 if agnostic else int(cls) + 1, "score": float(score),
                               "bbox": [float(box[0]), float(box[1]), float(box[2] - box[0]), float(box[3] - box[1])]})
        if args.save_predictions:
            low = (pred.confidence >= 0.05) & (pred.class_id >= 0) & (pred.class_id < len(NAMES))
            saved.append({"file": image_path.name, "width": w, "height": h, "gt_xyxy": [[round(v, 1) for v in b] for b in boxes],
                          "gt_class": classes, "pred_xyxy": [[round(float(v), 1) for v in b] for b in pred.xyxy[low]],
                          "pred_score": [round(float(v), 3) for v in pred.confidence[low]],
                          "pred_class": [NAMES[int(c)] for c in pred.class_id[low]]})
        keep = pred.confidence >= args.confidence
        per_image.append((np.array(boxes).reshape(-1, 4), np.array(classes, dtype=int), pred.xyxy[keep], pred.class_id[keep].astype(int)))

    with contextlib.redirect_stdout(io.StringIO()):
        coco_gt = COCO()
        coco_gt.dataset = gt
        coco_gt.createIndex()
        coco_dt = coco_gt.loadRes(detections) if detections else COCO()
        ev = COCOeval(coco_gt, coco_dt, "bbox")
        ev.evaluate()
        ev.accumulate()
        ev.summarize()
    present = sorted({a["category_id"] for a in gt["annotations"]})
    per_class = {}
    for cid in present:
        prec = ev.eval["precision"][:, :, cid - 1, 0, 2]  # IoU x recall, area=all, maxDets=100
        prec50 = ev.eval["precision"][0, :, cid - 1, 0, 2]
        per_class["any_object" if agnostic else NAMES[cid - 1]] = {"ap50_95": round(100 * float(prec[prec > -1].mean()), 1) if (prec > -1).any() else None,
                                     "ap50": round(100 * float(prec50[prec50 > -1].mean()), 1) if (prec50 > -1).any() else None}

    # Simple counts at --confidence, IoU 0.5, class must match (unless --class-agnostic).
    tp = fp = fn = 0
    false_alarm_images = 0
    false_by_class: dict[str, int] = {}
    missed_by_class: dict[str, int] = {}
    for boxes, classes, pboxes, pclasses in per_image:
        used = set()
        matched_pred = set()
        matched = 0
        if len(boxes) and len(pboxes):
            overlaps = iou(pboxes, boxes)
            for i in np.argsort(-overlaps.max(1)):
                for j in np.argsort(-overlaps[i]):
                    if overlaps[i, j] >= 0.5 and j not in used and (agnostic or pclasses[i] == classes[j]):
                        used.add(j)
                        matched_pred.add(i)
                        matched += 1
                        break
        for i, c in enumerate(pclasses):
            if i not in matched_pred:
                false_by_class[NAMES[c]] = false_by_class.get(NAMES[c], 0) + 1
        for j, c in enumerate(classes):
            if j not in used:
                name = "any_object" if agnostic else NAMES[c]
                missed_by_class[name] = missed_by_class.get(name, 0) + 1
        tp += matched
        fp += len(pboxes) - matched
        fn += len(boxes) - matched
        if not len(boxes) and len(pboxes):
            false_alarm_images += 1
    negatives = sum(1 for b, *_ in per_image if not len(b))
    result = {
        "checkpoint": str(args.checkpoint), "checkpoint_sha256": digest(args.checkpoint), "model": args.model,
        "source": str(args.test_set or args.dataset), "split": None if args.test_set else args.split, "device": device,
        "class_agnostic": agnostic, "images": len(items), "boxes": len(gt["annotations"]), "negative_images": negatives,
        "map50_95": round(100 * float(ev.stats[0]), 1), "map50": round(100 * float(ev.stats[1]), 1), "per_class": per_class,
        f"at_confidence_{args.confidence}": {"true_positives": tp, "false_positives": fp, "missed": fn,
                                             "precision": round(100 * tp / max(tp + fp, 1), 1), "recall": round(100 * tp / max(tp + fn, 1), 1),
                                             "negative_images_with_a_detection": false_alarm_images,
                                             "false_positives_by_class": false_by_class, "missed_by_class": missed_by_class},
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    if args.save_predictions:
        args.save_predictions.write_text("".join(json.dumps(row) + "\n" for row in saved))
    args.output.write_text(json.dumps(result, indent=2) + "\n")
    print(json.dumps(result, indent=1), flush=True)


if __name__ == "__main__":
    main()
