"""Pilot visible-object descriptions and boxes with a pinned, offline Qwen VLM.

All outputs are unverified pseudo-labels. No training labels, approved negatives
or train/validation splits are produced. The filename occupancy values are used
only in the source manifest, never in the model prompt. Every source is examined
as a full image and four overlapping crops enlarged to the full-frame input size;
coordinates map back to source pixels. Enlargement adds no new visual evidence.
Crop agreement is a triage signal, not an independent accuracy measurement.
Raw model responses and all view evidence stay alongside the merged suggestions.
Malformed or truncated model output aborts the pilot instead of dropping images.
Previews remain on the HPC. Audit the trial before scaling or adding segmentation.
"""

import argparse
import csv
import hashlib
import json
import os
import time
from collections import Counter
from importlib.metadata import version
from pathlib import Path
from typing import Literal, TypedDict, cast

import torch
from PIL import Image, ImageDraw
from transformers import BatchFeature, Qwen3VLForConditionalGeneration, Qwen3VLProcessor


class Configuration(TypedDict):
    model_id: str
    revision: str
    weight_sha256: dict[str, str]
    max_new_tokens: int
    merge_iou: float
    classes: list[str]
    prompt: str


class SourceImage(TypedDict):
    image: str
    sha256: str
    width: int
    height: int
    capture_group: str
    scene_id: int
    filename_seat_labels: list[int]


class VisibleObject(TypedDict):
    label: str
    description: str
    color: str | None
    features: list[str]
    bbox_2d: list[int]
    visibility: Literal["clear", "partial", "uncertain"]


class Inventory(TypedDict):
    objects: list[VisibleObject]
    scene_note: str


class ViewEvidence(TypedDict):
    view: str
    crop_xyxy: list[int]
    inventory: Inventory


class Candidate(TypedDict):
    label: str
    description: str
    color: str | None
    features: list[str]
    xyxy: list[float]
    visibility: str
    supporting_views: list[str]


class ImageResult(TypedDict):
    image: str
    source_sha256: str
    capture_group: str
    source_scene_id: int
    width: int
    height: int
    annotation_status: str
    training_eligible: bool
    split_assignment: str
    review_reasons: list[str]
    candidates: list[Candidate]
    evidence: list[ViewEvidence]


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def parse_inventory(raw: str, labels: list[str], context: str) -> Inventory:
    """Accept only the requested JSON schema and valid normalized object boxes."""
    value: object = json.loads(raw)
    if not isinstance(value, dict) or set(value) != {"objects", "scene_note"}:
        raise ValueError(f"{context}: expected exactly objects and scene_note fields")
    if not isinstance(value["scene_note"], str) or not isinstance(value["objects"], list):
        raise ValueError(f"{context}: objects must be a list and scene_note must be text")
    for item in value["objects"]:
        if not isinstance(item, dict) or set(item) != {"label", "description", "color", "features", "bbox_2d", "visibility"}:
            raise ValueError(f"{context}: unexpected object schema: {item}")
        if (not isinstance(item["label"], str) or item["label"] not in labels
                or not isinstance(item["visibility"], str) or item["visibility"] not in {"clear", "partial", "uncertain"}):
            raise ValueError(f"{context}: unsupported label or visibility: {item}")
        if (not isinstance(item["description"], str) or not item["description"].strip()
                or (item["color"] is not None and not isinstance(item["color"], str))
                or not isinstance(item["features"], list) or any(not isinstance(feature, str) for feature in item["features"])):
            raise ValueError(f"{context}: invalid visible attributes: {item}")
        box: object = item["bbox_2d"]
        if (not isinstance(box, list) or len(box) != 4
                or any(type(coordinate) is not int or not 0 <= coordinate <= 1000 for coordinate in box)
                or box[2] <= box[0] or box[3] <= box[1]):
            raise ValueError(f"{context}: invalid normalized box: {box}")
    return cast(Inventory, value)


def image_views(width: int, height: int) -> list[tuple[str, tuple[int, int, int, int]]]:
    """Return the full frame and overlapping 5/8-size corner crops."""
    crop_width: int = width * 5 // 8
    crop_height: int = height * 5 // 8
    return [("full", (0, 0, width, height)), ("top_left", (0, 0, crop_width, crop_height)),
            ("top_right", (width - crop_width, 0, width, crop_height)),
            ("bottom_left", (0, height - crop_height, crop_width, height)),
            ("bottom_right", (width - crop_width, height - crop_height, width, height))]


def infer_inventory(model: Qwen3VLForConditionalGeneration, processor: Qwen3VLProcessor,
                    image: Image.Image, config: Configuration, raw_path: Path) -> Inventory:
    """Generate deterministic JSON locally, retaining the exact response before validation."""
    messages: list[dict[str, object]] = [{"role": "user", "content": [
        {"type": "image", "image": image}, {"type": "text", "text": config["prompt"]}]}]
    inputs: BatchFeature = processor.apply_chat_template(messages, add_generation_prompt=True,
        tokenize=True, return_dict=True, return_tensors="pt").to("cuda")
    with torch.inference_mode():
        generated: torch.Tensor = model.generate(**inputs, max_new_tokens=config["max_new_tokens"],
                                                 do_sample=False, use_cache=True)
    tokens: torch.Tensor = generated[0, inputs["input_ids"].shape[-1]:]
    raw: str = processor.decode(tokens, skip_special_tokens=True).strip()
    raw_path.write_text(raw + "\n")
    if tokens.numel() >= config["max_new_tokens"]:
        raise ValueError(f"VLM response reached the token budget; inspect {raw_path} before increasing it")
    return parse_inventory(raw, config["classes"], str(raw_path))


def view_candidates(evidence: ViewEvidence) -> list[Candidate]:
    """Map view-relative normalized boxes to original-image pixel coordinates."""
    left, top, right, bottom = evidence["crop_xyxy"]
    candidates: list[Candidate] = []
    for item in evidence["inventory"]["objects"]:
        x1, y1, x2, y2 = item["bbox_2d"]
        candidates.append({"label": item["label"], "description": item["description"], "color": item["color"],
            "features": list(item["features"]), "visibility": item["visibility"], "supporting_views": [evidence["view"]],
            "xyxy": [left + x1 * (right - left) / 1000, top + y1 * (bottom - top) / 1000,
                     left + x2 * (right - left) / 1000, top + y2 * (bottom - top) / 1000]})
    return candidates


def intersection_over_union(first: list[float], second: list[float]) -> float:
    intersection: float = max(0.0, min(first[2], second[2]) - max(first[0], second[0])) * max(
        0.0, min(first[3], second[3]) - max(first[1], second[1]))
    first_area: float = (first[2] - first[0]) * (first[3] - first[1])
    second_area: float = (second[2] - second[0]) * (second[3] - second[1])
    return intersection / (first_area + second_area - intersection)


def merge_candidates(candidates: list[Candidate], threshold: float) -> list[Candidate]:
    """Retain the first box and all supporting views; never treat agreement as approval."""
    merged: list[Candidate] = []
    for candidate in candidates:
        matches: list[int] = [index for index, prior in enumerate(merged) if prior["label"] == candidate["label"]
                              and intersection_over_union(prior["xyxy"], candidate["xyxy"]) >= threshold]
        if not matches:
            merged.append({**candidate, "xyxy": list(candidate["xyxy"]), "features": list(candidate["features"]),
                           "supporting_views": list(candidate["supporting_views"])})
        else:
            index: int = matches[0]
            prior: Candidate = merged[index]
            merged[index] = {**prior, "supporting_views": sorted(set(prior["supporting_views"] + candidate["supporting_views"]))}
    return merged


def review_reasons(candidates: list[Candidate]) -> list[str]:
    reasons: list[str] = ["unverified_vlm_pseudo_labels"]
    if not candidates:
        reasons.append("empty_model_inventory_is_not_a_verified_negative")
    if any(len(item["supporting_views"]) == 1 for item in candidates):
        reasons.append("single_view_candidates")
    if any(item["label"] == "clothing" for item in candidates):
        reasons.append("check_loose_versus_worn_clothing")
    if any(item["label"] == "other_portable_item" for item in candidates):
        reasons.append("object_outside_nine_detector_classes")
    if any(item["visibility"] != "clear" for item in candidates):
        reasons.append("occlusion_or_uncertainty")
    return reasons


def save_preview(image: Image.Image, candidates: list[Candidate], destination: Path) -> None:
    preview: Image.Image = image.copy()
    draw: ImageDraw.ImageDraw = ImageDraw.Draw(preview)
    for index, item in enumerate(candidates, 1):
        draw.rectangle(tuple(item["xyxy"]), outline="yellow", width=2)
        draw.text((item["xyxy"][0], item["xyxy"][1]), f"{index}: {item['label']}", fill="yellow",
                  stroke_width=1, stroke_fill="black")
    draw.text((4, 4), "UNVERIFIED VLM SUGGESTIONS", fill="yellow", stroke_width=1, stroke_fill="black")
    preview.save(destination)


def save_contact_sheet(output: Path, results: list[ImageResult]) -> None:
    """Create a bounded overview on the HPC; detailed inspection still needs originals."""
    sheet: Image.Image = Image.new("RGB", (4 * 256, ((len(results) + 3) // 4) * 288), "white")
    draw: ImageDraw.ImageDraw = ImageDraw.Draw(sheet)
    for index, result in enumerate(results):
        with Image.open(output / "previews" / Path(result["image"]).name) as original:
            preview: Image.Image = original.copy()
        preview.thumbnail((256, 256))
        left: int = index % 4 * 256
        top: int = index // 4 * 288
        sheet.paste(preview, (left, top))
        draw.text((left + 4, top + 258), f"Image {index + 1}; {len(result['candidates'])} candidates", fill="black")
    sheet.save(output / "contact-sheet.png")


def run(dataset: Path, manifest: Path, output: Path, model_path: Path, config_path: Path) -> None:
    """Validate inputs, run the bounded pilot and retain unverified evidence only."""
    started: float = time.monotonic()
    config: Configuration = cast(Configuration, json.loads(config_path.read_text()))
    rows: list[SourceImage] = cast(list[SourceImage], json.loads(manifest.read_text()))
    if not 1 <= len(rows) <= 32 or len({row["image"] for row in rows}) != len(rows):
        raise ValueError("Use a unique 1–32 image pilot manifest; full-dataset annotation requires a separate audited rollout")
    if not os.environ.get("SLURM_JOB_ID") or not torch.cuda.is_available() or torch.cuda.device_count() != 1:
        raise RuntimeError("Run inside a Slurm GPU allocation exposing exactly one CUDA GPU")
    if not torch.cuda.is_bf16_supported(including_emulation=False):
        raise RuntimeError("The VLM pilot requires a GPU with native BF16 support")
    if not 0 < config["merge_iou"] < 1 or config["max_new_tokens"] < 128:
        raise ValueError(f"Invalid VLM merge/token configuration: {config_path}")
    for row in rows:
        path: Path = (dataset / row["image"]).resolve(strict=True)
        if path.parent != dataset / "images" or digest(path) != row["sha256"]:
            raise ValueError(f"Source image path or SHA-256 mismatch: {path}")
    provenance: object = json.loads((model_path / "source.json").read_text())
    if provenance != {"model_id": config["model_id"], "revision": config["revision"]}:
        raise ValueError(f"Unexpected VLM model provenance: {model_path}")
    for name, expected in config["weight_sha256"].items():
        if Path(name).name != name or digest(model_path / name) != expected:
            raise ValueError(f"VLM weight filename or SHA-256 mismatch: {model_path / name}")
    output.mkdir(parents=True, exist_ok=False)
    for folder in ("raw", "previews"):
        (output / folder).mkdir()
    (output / "requested-config.json").write_bytes(config_path.read_bytes())
    metadata: dict[str, object] = {"status": "pilot_started", "model": provenance, "manifest_sha256": digest(manifest),
        "script_sha256": digest(Path(__file__)), "images": len(rows), "views_per_image": 5,
        "slurm_job_id": os.environ["SLURM_JOB_ID"], "gpu": torch.cuda.get_device_name(0),
        "training_authorized": False, "crop_resize": "bicubic to full-frame input dimensions; no new detail recovered",
        "segmentation": "not_run; SAM3 requires gated model access",
        "versions": {name: version(name) for name in ("torch", "transformers", "Pillow")}}
    (output / "run-metadata.json").write_text(json.dumps(metadata, indent=2) + "\n")
    processor: Qwen3VLProcessor = Qwen3VLProcessor.from_pretrained(model_path, local_files_only=True)
    model: Qwen3VLForConditionalGeneration = Qwen3VLForConditionalGeneration.from_pretrained(
        model_path, local_files_only=True, dtype=torch.bfloat16, attn_implementation="sdpa").to("cuda").eval()
    results: list[ImageResult] = []
    with (output / "vlm-results.jsonl").open("x") as stream:
        for index, row in enumerate(rows, 1):
            with Image.open(dataset / row["image"]) as original:
                image: Image.Image = original.convert("RGB")
            if image.size != (row["width"], row["height"]):
                raise ValueError(f"Image dimensions differ from manifest: {row['image']}")
            evidence: list[ViewEvidence] = []
            for view, bounds in image_views(image.width, image.height):
                zoom: Image.Image = image.crop(bounds).resize(image.size, Image.Resampling.BICUBIC)
                inventory: Inventory = infer_inventory(model, processor, zoom, config,
                    output / "raw" / f"{index:02}-{view}.json")
                evidence.append({"view": view, "crop_xyxy": list(bounds), "inventory": inventory})
                print(json.dumps({"event": "vlm_view_complete", "image_index": index, "view": view,
                                  "objects": len(inventory["objects"])}), flush=True)
            candidates: list[Candidate] = merge_candidates([item for view in evidence for item in view_candidates(view)], config["merge_iou"])
            result: ImageResult = {"image": row["image"], "source_sha256": row["sha256"],
                "capture_group": row["capture_group"], "source_scene_id": row["scene_id"],
                "width": image.width, "height": image.height, "annotation_status": "vlm_pseudo_labels_pending_audit",
                "training_eligible": False, "split_assignment": "unassigned", "review_reasons": review_reasons(candidates),
                "candidates": candidates, "evidence": evidence}
            results.append(result)
            stream.write(json.dumps(result) + "\n")
            stream.flush()
            save_preview(image, candidates, output / "previews" / Path(row["image"]).name)
            print(json.dumps({"event": "vlm_image_complete", "complete": index, "total": len(rows),
                              "candidates": len(candidates), "elapsed_seconds": round(time.monotonic() - started, 1)}), flush=True)
    save_contact_sheet(output, results)
    with (output / "review.csv").open("x", newline="") as stream:
        writer: csv.DictWriter[str] = csv.DictWriter(stream, fieldnames=["image", "decision", "reviewer", "note", "reasons"])
        writer.writeheader()
        for result in results:
            writer.writerow({"image": result["image"], "decision": "pending", "reviewer": "", "note": "",
                             "reasons": ";".join(result["review_reasons"])})
    summary: dict[str, object] = {"status": "vlm_pilot_complete_audit_pending", "images": len(results),
        "views": len(results) * 5, "candidates": sum(len(row["candidates"]) for row in results),
        "class_counts": dict(Counter(item["label"] for row in results for item in row["candidates"])),
        "images_without_candidates": sum(not row["candidates"] for row in results),
        "reviewed_images": 0, "training_authorized": False, "elapsed_seconds": round(time.monotonic() - started, 1),
        "sampling": "object-enriched pilot; not an accuracy benchmark", "segmentation": "not_run; gated SAM3 access pending"}
    (output / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    (output / "run-metadata.json").write_text(json.dumps({**metadata, "status": summary["status"]}, indent=2) + "\n")
    print(json.dumps({"event": "vlm_pilot_complete", **summary}), flush=True)


def main() -> None:
    parser: argparse.ArgumentParser = argparse.ArgumentParser(description=__doc__)
    for name in ("dataset", "manifest", "output", "model", "config"):
        parser.add_argument("--" + name, required=True, type=Path)
    args: argparse.Namespace = parser.parse_args()
    run(args.dataset.resolve(strict=True), args.manifest.resolve(strict=True), args.output.resolve(),
        args.model.resolve(strict=True), args.config.resolve(strict=True))


if __name__ == "__main__":
    main()
