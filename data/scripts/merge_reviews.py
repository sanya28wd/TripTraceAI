"""Merge reviewer exports of one review bundle into a hash-pinned, train-only YOLO pool.

Run: python merge_reviews.py --bundle BUNDLE --assignments ASSIGNMENTS.json
         --export R1.json --export R2.json ... [--adjudication ADJ.json] --output NEW_DIR

Each export comes from review_server.py /api/export of one reviewer's package. Every
export must cover only the tasks assigned to that reviewer, and its image hashes must
match the bundle. Only approved boxes and confirmed no-target images become labels;
drafts, pending, deferred and excluded cases are listed but never used.

In this bundle each source image holds one object, and the same object model recurs
across scenes at the same position. Approved labels are therefore compared across
cases whose source boxes overlap (IoU >= 0.9). A disagreeing object is resolved by an
explicit --adjudication entry, else by a >= 80% majority of at least three approved
votes, else its cases are held out of training until someone adjudicates it.

The pool is train-only: validation stays on real cabin images. Files mirror the
SplitRow fields used by ml/scripts/training_dataset.py so a mixer can append them.
"""

import argparse
import hashlib
import json
import re
import shutil
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from typing import TypedDict, cast

from review_server import TARGET_CATEGORIES, Manifest, Task, load_manifest, validate_box

OTHER: str = "other_portable_item"
SAME_OBJECT_IOU: float = 0.9
MAJORITY_SHARE: float = 0.8
MAJORITY_MIN_VOTES: int = 3


class Decision(TypedDict):
    task_id: str
    reviewer_slot: int
    reviewer: str
    status: str
    category: str | None
    box: list[int]
    color: str
    description: str
    note: str
    extra_boxes: list[dict[str, object]]


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def iou(a: list[int], b: list[int]) -> float:
    inter: int = max(0, min(a[2], b[2]) - max(a[0], b[0])) * max(0, min(a[3], b[3]) - max(a[1], b[1]))
    union: int = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union


def load_exports(paths: list[Path], manifest: Manifest, assignments: dict[int, set[str]]) -> tuple[dict[str, Decision], list[dict[str, object]]]:
    """Check each export against its reviewer slot and the bundle; return one decision per task."""
    tasks: dict[str, Task] = {task["id"]: task for task in manifest["tasks"]}
    decisions: dict[str, Decision] = {}
    sources: list[dict[str, object]] = []
    for path in paths:
        raw: bytes = path.read_bytes()
        export: dict[str, object] = json.loads(raw)
        match: re.Match[str] | None = re.fullmatch(re.escape(manifest["dataset_id"]) + r"-reviewer-(\d+)", str(export.get("dataset_id")))
        if export.get("schema_version") != 1 or match is None:
            raise ValueError(f"{path}: not a schema-1 reviewer export of {manifest['dataset_id']}")
        slot: int = int(match[1])
        if export.get("target_categories") != list(TARGET_CATEGORIES):
            raise ValueError(f"{path}: target categories differ from the reviewer")
        records: list[dict[str, object]] = cast(list[dict[str, object]], export["records"])
        ids: set[str] = {cast(str, record["task_id"]) for record in records}
        if ids != assignments.get(slot):
            raise ValueError(f"{path}: tasks differ from reviewer {slot}'s assignment")
        for record in records:
            task: Task = tasks[cast(str, record["task_id"])]
            if record["source_sha256"] != task["sha256"] or record["source_box"] != task["source_box"]:
                raise ValueError(f"{path}: {task['id']} does not match the bundle image or source box")
            if task["id"] in decisions:
                raise ValueError(f"{task['id']} appears in more than one export")
            review: dict[str, object] = cast(dict[str, object], record["review"])
            annotations: list[dict[str, object]] = cast(list[dict[str, object]], review["annotations"])
            for annotation in annotations:
                validate_box(annotation["box"], task["width"], task["height"])
                if annotation["category"] is not None and annotation["category"] not in (*TARGET_CATEGORIES, OTHER):
                    raise ValueError(f"{task['id']}: unknown category {annotation['category']!r}")
            source: list[dict[str, object]] = [a for a in annotations if a["id"] == task["id"] + "-source"]
            primary: dict[str, object] = source[0] if source else {"category": None, "box": task["source_box"], "color": "", "description": ""}
            decisions[task["id"]] = {"task_id": task["id"], "reviewer_slot": slot, "reviewer": cast(str, review["reviewer"]),
                "status": cast(str, review["status"]), "category": cast(str | None, primary["category"]),
                "box": cast(list[int], primary["box"]), "color": cast(str, primary["color"]).strip(),
                "description": cast(str, primary["description"]).strip(), "note": cast(str, review["note"]).strip(),
                "extra_boxes": [a for a in annotations if a is not primary]}
        sources.append({"path": path.name, "sha256": digest(raw), "reviewer_slot": slot,
                        "exported_at": export.get("exported_at"), "statuses": dict(Counter(decisions[i]["status"] for i in ids))})
    missing: set[str] = set(tasks) - set(decisions)
    if missing:
        print(json.dumps({"event": "tasks_without_export", "count": len(missing)}), flush=True)
    return decisions, sources


def object_groups(manifest: Manifest) -> dict[str, str]:
    """Map each task to an object key: tasks whose source boxes overlap at IoU >= 0.9 share one key."""
    keys: list[tuple[str, list[int]]] = []
    assigned: dict[str, str] = {}
    for task in manifest["tasks"]:
        for key, box in keys:
            if iou(task["source_box"], box) >= SAME_OBJECT_IOU:
                assigned[task["id"]] = key
                break
        else:
            key = "box-" + "-".join(map(str, task["source_box"]))
            keys.append((key, task["source_box"]))
            assigned[task["id"]] = key
    return assigned


def resolve(decisions: dict[str, Decision], groups: dict[str, str], adjudication: dict[str, dict[str, str]]) -> tuple[dict[str, str], list[dict[str, object]]]:
    """Return each object's agreed category (missing = held out) and a record of every disagreement."""
    votes: dict[str, Counter[str]] = {}
    for decision in decisions.values():
        if decision["status"] == "approved" and decision["category"] is not None:
            votes.setdefault(groups[decision["task_id"]], Counter())[decision["category"]] += 1
    agreed: dict[str, str] = {}
    conflicts: list[dict[str, object]] = []
    for key, tally in sorted(votes.items()):
        if key in adjudication:
            agreed[key] = adjudication[key]["category"]
            rule: str = "adjudicated"
        elif len(tally) == 1:
            agreed[key] = next(iter(tally))
            continue
        else:
            category, count = tally.most_common(1)[0]
            total: int = sum(tally.values())
            rule = "held_out_pending_adjudication"
            if total >= MAJORITY_MIN_VOTES and count / total >= MAJORITY_SHARE:
                agreed[key] = category
                rule = "majority"
        if len(tally) > 1 or key in adjudication:
            conflicts.append({"object": key, "votes": dict(tally), "resolution": rule, "category": agreed.get(key),
                "tasks": sorted(d["task_id"] for d in decisions.values() if groups[d["task_id"]] == key and d["status"] == "approved")})
    for key in adjudication:
        if key not in votes:
            raise ValueError(f"Adjudication names an object with no approved votes: {key}")
    return agreed, conflicts


def build(args: argparse.Namespace) -> None:
    bundle: Path = args.bundle.resolve(strict=True)
    manifest: Manifest = load_manifest(bundle)
    assignments: dict[int, set[str]] = {batch["reviewer"]: set(batch["task_ids"]) for batch in json.loads(args.assignments.read_text())["batches"]}
    decisions, sources = load_exports(args.export, manifest, assignments)
    adjudication: dict[str, dict[str, str]] = json.loads(args.adjudication.read_text())["objects"] if args.adjudication else {}
    for key, entry in adjudication.items():
        if entry.get("category") not in (*TARGET_CATEGORIES, OTHER) or not entry.get("decided_by", "").strip():
            raise ValueError(f"Adjudication for {key} needs a known category and decided_by")
    groups: dict[str, str] = object_groups(manifest)
    agreed, conflicts = resolve(decisions, groups, adjudication)

    output: Path = args.output.resolve()
    output.mkdir(parents=True, exist_ok=False)
    for folder in ("images", "labels"):
        (output / folder).mkdir()
    rows: list[dict[str, object]] = []
    objects: list[dict[str, object]] = []
    skipped: Counter[str] = Counter()
    for task in manifest["tasks"]:
        decision: Decision | None = decisions.get(task["id"])
        if decision is None:
            skipped["no_export"] += 1
            continue
        key: str = groups[task["id"]]
        lines: list[str] = []
        if decision["status"] == "approved":
            if decision["category"] is None or key not in agreed:
                skipped["held_out_pending_adjudication"] += 1
                continue
            category: str = agreed[key]
            if category == OTHER and not args.other_items_as_negatives:
                skipped["approved_other_item"] += 1
                continue
            boxes: list[tuple[str, list[int]]] = [(category, decision["box"])]
            boxes += [(cast(str, extra["category"]), cast(list[int], extra["box"])) for extra in decision["extra_boxes"]]
            if any(label is None for label, _ in boxes):
                skipped["approved_with_unlabelled_box"] += 1
                continue
            for label, (left, top, right, bottom) in boxes:
                if label in TARGET_CATEGORIES:
                    lines.append(f"{TARGET_CATEGORIES.index(label)} {(left + right) / (2 * task['width']):.6f} {(top + bottom) / (2 * task['height']):.6f} "
                                 f"{(right - left) / task['width']:.6f} {(bottom - top) / task['height']:.6f}")
            objects.append({"task_id": task["id"], "image": Path(task["source_image"]).name, "object": key,
                "category": category, "reviewer_category": decision["category"], "box_xyxy": decision["box"],
                "color": decision["color"], "description": decision["description"], "note": decision["note"],
                "reviewer": decision["reviewer"], "reviewer_slot": decision["reviewer_slot"], "detector_label": category in TARGET_CATEGORIES})
        elif decision["status"] != "no_target":
            skipped[decision["status"]] += 1
            continue
        name: str = Path(task["source_image"]).name
        image: Path = output / "images" / name
        shutil.copyfile(bundle / task["image"], image)
        if digest(image.read_bytes()) != task["sha256"]:
            raise ValueError(f"Copied image hash differs: {name}")
        label: Path = output / "labels" / (Path(name).stem + ".txt")
        label.write_text("".join(line + "\n" for line in lines))
        rows.append({"image": f"images/{name}", "sha256": task["sha256"], "label": f"labels/{label.name}",
            "label_sha256": digest(label.read_bytes()), "capture_session": task["capture_group"], "task_id": task["id"],
            "source_scene_id": task["source_scene_id"], "object": key, "reviewer_slot": decision["reviewer_slot"],
            "negative": not lines})

    (output / "train-pool.json").write_text(json.dumps(rows, indent=1) + "\n")
    (output / "objects.jsonl").write_text("".join(json.dumps(item) + "\n" for item in objects))
    (output / "classes.json").write_text(json.dumps(list(TARGET_CATEGORIES)) + "\n")
    box_counts: Counter[str] = Counter(TARGET_CATEGORIES[int(line.split()[0])] for row in rows
                                       for line in (output / cast(str, row["label"])).read_text().splitlines())
    report: dict[str, object] = {"created_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "dataset_id": manifest["dataset_id"], "bundle_manifest_sha256": digest((bundle / "manifest.json").read_bytes()),
        "exports": sources, "adjudication_sha256": digest(args.adjudication.read_bytes()) if args.adjudication else None,
        "other_items_as_negatives": args.other_items_as_negatives,
        "role": "train_only; validate on real cabin images", "tasks": len(manifest["tasks"]),
        "images": len(rows), "negative_images": sum(cast(bool, row["negative"]) for row in rows), "boxes": dict(box_counts),
        "not_used": dict(skipped), "conflicts": conflicts,
        "rules": {"same_object_iou": SAME_OBJECT_IOU, "majority_share": MAJORITY_SHARE, "majority_min_votes": MAJORITY_MIN_VOTES},
        "training_authorized": False}
    (output / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps({"event": "reviews_merged", "output": str(output), **{k: report[k] for k in ("images", "negative_images", "boxes", "not_used")},
                      "conflicts": [{k: c[k] for k in ("object", "votes", "resolution", "category")} for c in conflicts]}, indent=1), flush=True)


def main() -> None:
    parser: argparse.ArgumentParser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--bundle", required=True, type=Path)
    parser.add_argument("--assignments", required=True, type=Path)
    parser.add_argument("--export", required=True, type=Path, action="append")
    parser.add_argument("--adjudication", type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--other-items-as-negatives", action="store_true",
                        help="Use images whose only object was approved as a non-target item as empty-label images.")
    build(parser.parse_args())


if __name__ == "__main__":
    main()
