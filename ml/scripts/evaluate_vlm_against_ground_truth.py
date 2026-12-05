"""Score a VLM pilot's object boxes against the imported synthetic ground truth.

Run: python evaluate_vlm_against_ground_truth.py DATASET PILOT_OUTPUT IOU
DATASET contains synthetic-labels/ground-truth.jsonl; PILOT_OUTPUT is a finished
propose_vlm_annotations.py directory. Each everyday-object box is matched to at most
one VLM candidate (highest IoU first, label ignored). Reported:
- found / missed ground-truth objects and the IoU of each match
- unmatched candidates, split by whether they mostly lie on a labelled person or seat
- the VLM's suggested category for each matched object, written to
  category-review.csv for a person to accept or correct.
Ground truth has no categories, so category accuracy is not measured here.
A 32-image pilot gives a rough estimate, not a benchmark. Standard library only.
"""

import csv
import json
import sys
from collections import Counter
from pathlib import Path
from statistics import mean, median
from typing import TypedDict, cast


class Box(TypedDict):
    label: str
    xyxy: list[float]


class Candidate(TypedDict):
    label: str
    description: str
    visibility: str
    supporting_views: list[str]
    xyxy: list[float]


def area(box: list[float]) -> float:
    return max(0.0, box[2] - box[0]) * max(0.0, box[3] - box[1])


def intersection(first: list[float], second: list[float]) -> float:
    return area([max(first[0], second[0]), max(first[1], second[1]), min(first[2], second[2]), min(first[3], second[3])])


def iou(first: list[float], second: list[float]) -> float:
    shared: float = intersection(first, second)
    return shared / (area(first) + area(second) - shared)


def spreadsheet_literal(value: object) -> object:
    if isinstance(value, str) and (value.startswith(("\t", "\r", "\n")) or value.lstrip().startswith(("=", "+", "-", "@"))):
        return "'" + value
    return value


def evaluate(dataset: Path, pilot: Path, threshold: float) -> None:
    if not 0 < threshold < 1:
        raise ValueError("IoU threshold must be between 0 and 1")
    truth: dict[str, dict[str, object]] = {}
    for line in (dataset / "synthetic-labels" / "ground-truth.jsonl").read_text().splitlines():
        row: dict[str, object] = json.loads(line)
        truth[cast(str, row["image"])] = row
    manifest: Path = pilot / "summary.json"
    if not manifest.is_file():
        raise ValueError(f"Pilot {pilot} has no completion summary")
    completion: dict[str, object] = json.loads(manifest.read_text())
    if completion.get("status") != "vlm_pilot_complete_audit_pending":
        raise ValueError(f"Pilot {pilot} did not finish")
    results: list[dict[str, object]] = [json.loads(line) for line in (pilot / "vlm-results.jsonl").read_text().splitlines()]
    image_ids: list[str] = [cast(str, row["image"]) for row in results]
    if not results or completion.get("images") != len(results) or len(set(image_ids)) != len(results):
        raise ValueError(f"Pilot {pilot} has missing or duplicate image results")
    matched_iou: list[float] = []
    missed: int = 0
    unmatched: Counter[str] = Counter()
    unmatched_labels: Counter[str] = Counter()
    rows: list[dict[str, object]] = []
    per_image: list[dict[str, object]] = []
    for result in results:
        image: str = cast(str, result["image"])
        record: dict[str, object] | None = truth.get(image)
        if record is None or record["sha256"] != result["source_sha256"]:
            raise ValueError(f"Pilot image is missing from ground truth or its SHA-256 differs: {image}")
        boxes: list[Box] = cast(list[Box], record["boxes"])
        objects: list[Box] = [box for box in boxes if box["label"] == "everyday_object"]
        others: list[Box] = [box for box in boxes if box["label"] != "everyday_object"]
        candidates: list[Candidate] = cast(list[Candidate], result["candidates"])
        if any(area(candidate["xyxy"]) <= 0 for candidate in candidates):
            raise ValueError(f"Pilot output has an empty candidate box: {image}")
        pairs: list[tuple[float, int, int]] = sorted(((iou(box["xyxy"], candidate["xyxy"]), index, choice)
            for index, box in enumerate(objects) for choice, candidate in enumerate(candidates)), reverse=True)
        used_truth: set[int] = set()
        used_candidates: set[int] = set()
        for overlap, index, choice in pairs:
            if overlap >= threshold and index not in used_truth and choice not in used_candidates:
                used_truth.add(index)
                used_candidates.add(choice)
                candidate: Candidate = candidates[choice]
                matched_iou.append(overlap)
                rows.append({"image": image, "truth_xyxy": objects[index]["xyxy"], "iou": round(overlap, 3),
                    "suggested_category": candidate["label"], "description": candidate["description"],
                    "visibility": candidate["visibility"], "supporting_views": ";".join(candidate["supporting_views"]),
                    "decision": "pending", "final_category": "", "reviewer": "", "note": ""})
        missed += len(objects) - len(used_truth)
        for index in range(len(objects)):
            if index not in used_truth:
                rows.append({"image": image, "truth_xyxy": objects[index]["xyxy"], "iou": "",
                    "suggested_category": "", "description": "missed by VLM", "visibility": "", "supporting_views": "",
                    "decision": "pending", "final_category": "", "reviewer": "", "note": ""})
        for choice, candidate in enumerate(candidates):
            if choice in used_candidates:
                continue
            covered: float = max((intersection(candidate["xyxy"], box["xyxy"]) / area(candidate["xyxy"])
                                  for box in others), default=0.0)
            unmatched["on_person_or_seat" if covered >= 0.5 else "elsewhere"] += 1
            unmatched_labels[candidate["label"]] += 1
        per_image.append({"image": image, "truth_objects": len(objects), "found": len(used_truth),
                          "candidates": len(candidates), "unmatched_candidates": len(candidates) - len(used_candidates)})
    total_truth: int = len(matched_iou) + missed
    summary: dict[str, object] = {"status": "vlm_box_evaluation_complete; category_review_pending",
        "iou_threshold": threshold, "images": len(results), "truth_objects": total_truth, "found": len(matched_iou),
        "missed": missed, "recall": round(len(matched_iou) / total_truth, 3) if total_truth else None,
        "matched_iou_mean": round(mean(matched_iou), 3) if matched_iou else None,
        "matched_iou_median": round(median(matched_iou), 3) if matched_iou else None,
        "unmatched_candidates": dict(unmatched), "unmatched_candidate_labels": dict(unmatched_labels),
        "suggested_categories": dict(Counter(cast(str, row["suggested_category"]) for row in rows if row["suggested_category"])),
        "caveats": ["pilot sample, not a benchmark", "ground truth has no categories; suggestions are unverified",
                    "unmatched candidates elsewhere may be real unlabelled objects; inspect previews"],
        "per_image": per_image, "training_authorized": False}
    evaluation_output: Path = pilot / "ground-truth-evaluation.json"
    review_output: Path = pilot / "category-review.csv"
    if evaluation_output.exists() or review_output.exists():
        raise FileExistsError(f"Evaluation output already exists in {pilot}")
    with review_output.open("x", newline="") as stream:
        writer: csv.DictWriter[str] = csv.DictWriter(stream, fieldnames=list(rows[0]) if rows else ["image"], quoting=csv.QUOTE_ALL)
        writer.writeheader()
        writer.writerows({field: spreadsheet_literal(value) for field, value in row.items()} for row in rows)
    with evaluation_output.open("x") as stream:
        stream.write(json.dumps(summary, indent=2) + "\n")
    print(json.dumps({key: value for key, value in summary.items() if key != "per_image"}, indent=2))


if __name__ == "__main__":
    if len(sys.argv) != 4:
        raise SystemExit("Usage: evaluate_vlm_against_ground_truth.py DATASET PILOT_OUTPUT IOU")
    evaluate(Path(sys.argv[1]).resolve(strict=True), Path(sys.argv[2]).resolve(strict=True), float(sys.argv[3]))
