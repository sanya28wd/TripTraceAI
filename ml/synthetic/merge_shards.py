"""Merge rendered synthetic scenes into training/review files.

Outputs in OUTPUT:
  annotations_all.coco.json       every annotated object, fine categories (37)
  annotations_detector.coco.json  only the nine detector classes, ids 0-8
  labels/NNNNN.txt                YOLO boxes for the nine detector classes
  descriptions.jsonl              one record per annotated object (search text)
  captions.jsonl                  one record per image
  review/contact_*.jpg            boxed thumbnails with short descriptions
  summary.json                    counts per category, camera mode, failures
"""
from __future__ import annotations

import argparse
import collections
import json
from pathlib import Path

from PIL import Image, ImageDraw


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--config", required=True)
    ap.add_argument("--output", required=True)
    args = ap.parse_args()
    cfg = json.loads(Path(args.config).read_text())
    out = Path(args.output)
    metas = [json.loads(p.read_text()) for p in sorted((out / "meta").glob("*.json"))]

    fine = [c["id"] for c in cfg["categories"]]
    det = cfg["detector_classes"]
    coco_all = {"images": [], "annotations": [], "categories": [{"id": i, "name": n} for i, n in enumerate(fine)]}
    coco_det = {"images": [], "annotations": [], "categories": [{"id": i, "name": n} for i, n in enumerate(det)]}
    (out / "labels").mkdir(exist_ok=True)
    counts = collections.Counter()
    modes = collections.Counter()
    ann_id = 0
    with open(out / "descriptions.jsonl", "w") as fd, open(out / "captions.jsonl", "w") as fc:
        for m in metas:
            img = {"id": m["image_id"], "file_name": m["file_name"], "width": m["width"], "height": m["height"]}
            coco_all["images"].append(img)
            coco_det["images"].append(img)
            modes[m["camera"]["mode"]] += 1
            fc.write(json.dumps({"image_id": m["image_id"], "file_name": m["file_name"], "caption": m["caption"]}) + "\n")
            yolo = []
            for o in m["objects"]:
                if not o["annotated"]:
                    continue
                counts[o["category"]] += 1
                x, y, w, h = o["bbox_xywh"]
                base = {"image_id": m["image_id"], "bbox": [x, y, w, h], "area": o["visible_pixels"], "iscrowd": 0,
                        "segmentation": o["segmentation"], "difficult": o["difficult"]}
                ann_id += 1
                coco_all["annotations"].append({**base, "id": ann_id, "category_id": fine.index(o["category"])})
                if o["detector_class"]:
                    cid = det.index(o["detector_class"])
                    coco_det["annotations"].append({**base, "id": ann_id, "category_id": cid})
                    yolo.append(f"{cid} {(x + w / 2) / m['width']:.6f} {(y + h / 2) / m['height']:.6f} {w / m['width']:.6f} {h / m['height']:.6f}")
                fd.write(json.dumps({
                    "annotation_id": ann_id, "image_id": m["image_id"], "file_name": m["file_name"], "bbox_xywh": o["bbox_xywh"],
                    "category": o["category"], "detector_class": o["detector_class"], "description": o["description"],
                    "short_description": o["short_description"], "colours": o["colour"]["colours"], "region": o["region"],
                    "pose": o["pose"], "size_cm": o["size_cm"], "search_terms": o["search_terms"], "difficult": o["difficult"],
                    "model_uid": o["model"]["uid"], "model_license": o["model"]["license"],
                }) + "\n")
            (out / "labels" / f"{m['image_id']:05d}.txt").write_text("\n".join(yolo) + ("\n" if yolo else ""))
    (out / "annotations_all.coco.json").write_text(json.dumps(coco_all))
    (out / "annotations_detector.coco.json").write_text(json.dumps(coco_det))

    # Contact sheets: 4 x 3 thumbnails per page with boxes and short descriptions.
    (out / "review").mkdir(exist_ok=True)
    tw, th, cols, rows = 480, 360, 4, 3
    for page in range(0, len(metas), cols * rows):
        sheet = Image.new("RGB", (cols * tw, rows * (th + 70)), "white")
        for i, m in enumerate(metas[page: page + cols * rows]):
            im = Image.open(out / m["file_name"]).convert("RGB")
            sx, sy = tw / m["width"], th / m["height"]
            im = im.resize((tw, th))
            d = ImageDraw.Draw(im)
            labels = []
            for o in m["objects"]:
                if o["annotated"]:
                    x, y, w, h = o["bbox_xywh"]
                    d.rectangle([x * sx, y * sy, (x + w) * sx, (y + h) * sy], outline="lime" if o["detector_class"] else "orange", width=2)
                    labels.append(o["short_description"])
            px, py = (i % cols) * tw, (i // cols) * (th + 70)
            sheet.paste(im, (px, py))
            t = ImageDraw.Draw(sheet)
            t.text((px + 4, py + th + 2), f"#{m['image_id']} {m['camera']['mode']}", fill="black")
            line, y0 = "", py + th + 16
            for lab in labels:
                if len(line) + len(lab) > 70:
                    t.text((px + 4, y0), line, fill="black")
                    y0, line = y0 + 12, ""
                line += lab + "; "
            t.text((px + 4, y0), line or "(empty cabin)", fill="black")
        sheet.save(out / "review" / f"contact_{page // (cols * rows):03d}.jpg", quality=88)

    expected = set(range(cfg["images"]))
    done = {m["image_id"] for m in metas}
    summary = {"images": len(metas), "missing_indices": sorted(expected - done), "objects_per_category": dict(counts.most_common()),
               "detector_annotations": len(coco_det["annotations"]), "all_annotations": len(coco_all["annotations"]),
               "camera_modes": dict(modes), "empty_images": sum(1 for m in metas if not any(o["annotated"] for o in m["objects"]))}
    (out / "summary.json").write_text(json.dumps(summary, indent=1))
    print(json.dumps(summary, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
