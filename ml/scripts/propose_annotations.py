"""Generate unreviewed object boxes on a Slurm GPU; never create training labels.

Use a complete or explicitly selected image-manifest.json from stage_drive_images.
All raw images and their original annotation queue remain unchanged. Empty model
predictions are NOT negative ground truth. Review every image at full resolution,
correct classes and boxes, add missed objects and explicitly confirm negatives.
Exclude people, child seats, vehicle fixtures and worn clothing; annotate visible
loose objects using tight visible-extent boxes. Flag uncertain or occluded items.

The output includes JSONL proposals, PNG overlays, a pending review CSV and Label
Studio tasks with predictions only (no completed annotations). For local-file
imports, set LABEL_STUDIO_LOCAL_FILES_SERVING_ENABLED=true and
LABEL_STUDIO_LOCAL_FILES_DOCUMENT_ROOT to the dataset root. Import the generated
label-studio-config.xml and label-studio-tasks.json into a private instance.
No annotation server is installed or started by this script. Splits stay unassigned.
"""

import argparse
import csv
import hashlib
import json
import math
import os
from collections import Counter
from importlib.metadata import version
from pathlib import Path
from typing import TypedDict, cast
from urllib.parse import quote
from xml.etree.ElementTree import Element, SubElement, tostring

import torch
from PIL import Image, ImageDraw
from torchvision.ops import batched_nms, box_convert
from transformers import BatchEncoding, BatchFeature, GroundingDinoForObjectDetection, GroundingDinoProcessor
from transformers.models.grounding_dino.modeling_grounding_dino import GroundingDinoObjectDetectionOutput


class ClassSpec(TypedDict):
    name: str
    prompt: str


class Configuration(TypedDict):
    model_id: str
    revision: str
    model_sha256: str
    threshold: float
    nms_iou: float
    batch_size: int
    classes: list[ClassSpec]


class SourceImage(TypedDict):
    image: str
    sha256: str
    width: int
    height: int
    capture_group: str
    scene_id: int
    filename_seat_labels: list[int]


class Proposal(TypedDict):
    class_id: int
    label: str
    score: float
    xyxy: list[float]


class Prediction(TypedDict):
    image: str
    source_sha256: str
    width: int
    height: int
    capture_group: str
    source_scene_id: int
    filename_seat_labels: list[int]
    annotation_status: str
    split_assignment: str
    training_eligible: bool
    review_reasons: list[str]
    proposals: list[Proposal]


class RectangleValue(TypedDict):
    x: float
    y: float
    width: float
    height: float
    rotation: int
    rectanglelabels: list[str]


RectangleResult = TypedDict("RectangleResult", {
    "id": str, "from_name": str, "to_name": str, "type": str,
    "original_width": int, "original_height": int,
    "image_rotation": int, "score": float, "value": RectangleValue,
})


class StudioPrediction(TypedDict):
    model_version: str
    result: list[RectangleResult]


class StudioTask(TypedDict):
    data: dict[str, str]
    predictions: list[StudioPrediction]


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def token_groups(processor: GroundingDinoProcessor, classes: list[ClassSpec]) -> tuple[str, list[list[int]], list[int]]:
    """Map prompt token offsets to explicit detector IDs, avoiding decoded-label guessing."""
    text: str = ""
    spans: list[tuple[int, int]] = []
    for item in classes:
        spans.append((len(text), len(text) + len(item["prompt"])))
        text += item["prompt"] + ". "
    encoded: BatchEncoding = processor.tokenizer(text, return_offsets_mapping=True)
    offsets: list[tuple[int, int]] = cast(list[tuple[int, int]], encoded["offset_mapping"])
    groups: list[list[int]] = [[index for index, (left, right) in enumerate(offsets)
                               if left < end and right > start] for start, end in spans]
    if any(not group for group in groups):
        raise ValueError(f"A class has no prompt tokens: {classes}")
    return text, groups, cast(list[int], encoded["input_ids"])


def extract_proposals(logits: torch.Tensor, boxes: torch.Tensor, groups: list[list[int]],
                      width: int, height: int, config: Configuration) -> list[Proposal]:
    """Select each query's best prompt and suppress duplicate boxes within that class."""
    probabilities: torch.Tensor = logits.sigmoid()
    if not torch.isfinite(probabilities).all() or not torch.isfinite(boxes).all():
        raise ValueError("Annotation model returned nonfinite scores or boxes")
    class_scores: torch.Tensor = torch.stack([probabilities[:, indices].amax(dim=1) for indices in groups], dim=1)
    scores, labels = class_scores.max(dim=1)
    keep: torch.Tensor = scores >= config["threshold"]
    coordinates: torch.Tensor = box_convert(boxes[keep], in_fmt="cxcywh", out_fmt="xyxy").clamp(0, 1)
    scores, labels = scores[keep], labels[keep]
    valid: torch.Tensor = (coordinates[:, 2] > coordinates[:, 0]) & (coordinates[:, 3] > coordinates[:, 1])
    coordinates, scores, labels = coordinates[valid], scores[valid], labels[valid]
    selected: torch.Tensor = batched_nms(coordinates, scores, labels, config["nms_iou"])
    scale: torch.Tensor = coordinates.new_tensor([width, height, width, height])
    results: list[Proposal] = []
    for index in selected.tolist():
        class_id: int = int(labels[index].item())
        results.append({"class_id": class_id, "label": config["classes"][class_id]["name"],
                        "score": float(scores[index].item()), "xyxy": (coordinates[index] * scale).tolist()})
    return results


def review_reasons(record: SourceImage, proposals: list[Proposal]) -> list[str]:
    """Prioritize likely misses and false positives without inferring ground truth."""
    reasons: list[str] = ["all_images_require_visual_review"]
    if not proposals:
        reasons.append("no_model_boxes_is_not_a_confirmed_negative")
    if 4 in record["filename_seat_labels"]:
        reasons.append("filename_everyday_object_flag_check_visible_item")
    if any(box["label"] == "clothing" for box in proposals):
        reasons.append("exclude_worn_clothing")
    if any(box["score"] < 0.35 for box in proposals):
        reasons.append("low_confidence_proposals")
    if any((box["xyxy"][2] - box["xyxy"][0]) * (box["xyxy"][3] - box["xyxy"][1]) < 32**2 for box in proposals):
        reasons.append("small_object_check_full_resolution")
    return reasons


def studio_task(prediction: Prediction, model_version: str) -> StudioTask:
    """Export suggestions as predictions, keeping completed annotations absent."""
    results: list[RectangleResult] = []
    width: int = prediction["width"]
    height: int = prediction["height"]
    for index, box in enumerate(prediction["proposals"]):
        left, top, right, bottom = box["xyxy"]
        value: RectangleValue = {"x": left / width * 100, "y": top / height * 100,
                                 "width": (right - left) / width * 100, "height": (bottom - top) / height * 100,
                                 "rotation": 0, "rectanglelabels": [box["label"]]}
        results.append({"id": f"box-{index}", "from_name": "label", "to_name": "image", "type": "rectanglelabels",
                        "original_width": width, "original_height": height, "image_rotation": 0,
                        "score": box["score"], "value": value})
    return {"data": {"image": "/data/local-files/?d=" + quote(prediction["image"], safe="/"),
                     "source_sha256": prediction["source_sha256"], "review_status": "pending"},
            "predictions": [{"model_version": model_version, "result": results}]}


def save_preview(image: Image.Image, proposals: list[Proposal], destination: Path) -> None:
    preview: Image.Image = image.copy()
    draw: ImageDraw.ImageDraw = ImageDraw.Draw(preview)
    for box in proposals:
        draw.rectangle(tuple(box["xyxy"]), outline="yellow", width=2)
        draw.text((box["xyxy"][0], box["xyxy"][1]), f"{box['label']} {box['score']:.2f}",
                  fill="yellow", stroke_width=1, stroke_fill="black")
    draw.text((4, 4), "UNREVIEWED MODEL PROPOSALS", fill="yellow", stroke_width=1, stroke_fill="black")
    preview.save(destination)


def label_configuration(classes: list[ClassSpec]) -> str:
    root: Element = Element("View")
    SubElement(root, "Header", value="Review every image; suggestions are not approved labels.")
    SubElement(root, "Image", name="image", value="$image", zoom="true")
    labels: Element = SubElement(root, "RectangleLabels", name="label", toName="image")
    for item in classes:
        SubElement(labels, "Label", value=item["name"])
    choices: Element = SubElement(root, "Choices", name="decision", toName="image", choice="single", required="true")
    for value in ("corrected_positive", "confirmed_no_target_object", "exclude_or_uncertain"):
        SubElement(choices, "Choice", value=value)
    SubElement(root, "TextArea", name="review_note", toName="image", rows="3", placeholder="Misses, occlusion, class uncertainty or exclusion reason")
    return tostring(root, encoding="unicode") + "\n"


def run(dataset: Path, manifest: Path, output: Path, model_path: Path, config_path: Path) -> None:
    """Run inference with offline, pinned weights; fail without changing raw source data."""
    config: Configuration = cast(Configuration, json.loads(config_path.read_text()))
    expected: list[str] = ["smartphone", "laptop", "suitcase", "wallet", "backpack", "clothing", "keys", "glasses", "handbag"]
    if ([item["name"] for item in config["classes"]] != expected or config["batch_size"] < 1
            or any(not math.isfinite(config[key]) or not 0 < config[key] < 1 for key in ("threshold", "nms_iou"))):
        raise ValueError(f"Invalid nine-class annotation configuration: {config_path}")
    if not os.environ.get("SLURM_JOB_ID") or not torch.cuda.is_available() or torch.cuda.device_count() != 1:
        raise RuntimeError("Run annotation inference inside a Slurm allocation exposing exactly one CUDA GPU")
    source: list[SourceImage] = cast(list[SourceImage], json.loads(manifest.read_text()))
    if not source or len({row["image"] for row in source}) != len(source):
        raise ValueError(f"Expected unique, nonempty source records: {manifest}")
    for record in source:
        path: Path = (dataset / record["image"]).resolve(strict=True)
        if path.parent != dataset / "images" or digest(path) != record["sha256"]:
            raise ValueError(f"Source path or SHA-256 mismatch: {path}")
    provenance: dict[str, str] = cast(dict[str, str], json.loads((model_path / "source.json").read_text()))
    if provenance != {"model_id": config["model_id"], "revision": config["revision"]}:
        raise ValueError(f"Model provenance differs from configuration: {model_path}")
    model_hash: str = digest(model_path / "model.safetensors")
    if model_hash != config["model_sha256"]:
        raise ValueError(f"Model SHA-256 mismatch: {model_path}; expected {config['model_sha256']}, got {model_hash}")
    output.mkdir(parents=True, exist_ok=False)
    (output / "previews").mkdir()
    (output / "requested-config.json").write_bytes(config_path.read_bytes())
    metadata: dict[str, object] = {"status": "inference_started", "training_authorized": False,
        "dataset": str(dataset), "manifest_sha256": digest(manifest), "images": len(source),
        "model": provenance, "model_sha256": model_hash,
        "script_sha256": digest(Path(__file__)),
        "slurm_job_id": os.environ["SLURM_JOB_ID"], "gpu": torch.cuda.get_device_name(0),
        "versions": {name: version(name) for name in ("torch", "torchvision", "transformers", "Pillow")}}
    (output / "run-metadata.json").write_text(json.dumps(metadata, indent=2) + "\n")
    processor: GroundingDinoProcessor = GroundingDinoProcessor.from_pretrained(model_path, local_files_only=True)
    model: GroundingDinoForObjectDetection = GroundingDinoForObjectDetection.from_pretrained(
        model_path, local_files_only=True, disable_custom_kernels=True).to("cuda").eval()
    text, groups, token_ids = token_groups(processor, config["classes"])
    predictions: list[Prediction] = []
    with (output / "proposals.jsonl").open("x") as stream:
        for start in range(0, len(source), config["batch_size"]):
            records: list[SourceImage] = source[start:start + config["batch_size"]]
            images: list[Image.Image] = []
            for record in records:
                with Image.open(dataset / record["image"]) as original:
                    images.append(original.convert("RGB"))
                if images[-1].size != (record["width"], record["height"]):
                    raise ValueError(f"Source dimensions changed: {record['image']}")
            inputs: BatchFeature = processor(images=images, text=[text] * len(images), padding=True, return_tensors="pt").to("cuda")
            if inputs["input_ids"][0].tolist() != token_ids:
                raise ValueError("Processor altered prompt token positions; cannot assign detector class IDs")
            with torch.inference_mode():
                outputs: GroundingDinoObjectDetectionOutput = model(**inputs)
            for index, (record, image) in enumerate(zip(records, images, strict=True)):
                proposals: list[Proposal] = extract_proposals(outputs.logits[index], outputs.pred_boxes[index],
                    groups, image.width, image.height, config)
                prediction: Prediction = {"image": record["image"], "source_sha256": record["sha256"],
                    "width": image.width, "height": image.height, "capture_group": record["capture_group"],
                    "source_scene_id": record["scene_id"], "filename_seat_labels": record["filename_seat_labels"],
                    "annotation_status": "model_proposals_pending_review", "split_assignment": "unassigned",
                    "training_eligible": False, "review_reasons": review_reasons(record, proposals), "proposals": proposals}
                predictions.append(prediction)
                stream.write(json.dumps(prediction) + "\n")
                stream.flush()
                save_preview(image, proposals, output / "previews" / Path(record["image"]).name)
            print(json.dumps({"event": "annotation_progress", "complete": len(predictions), "total": len(source)}), flush=True)
    tasks: list[StudioTask] = [studio_task(row, config["model_id"] + "@" + config["revision"]) for row in predictions]
    (output / "label-studio-tasks.json").write_text(json.dumps(tasks) + "\n")
    (output / "label-studio-config.xml").write_text(label_configuration(config["classes"]))
    with (output / "review.csv").open("x", newline="") as stream:
        writer: csv.DictWriter[str] = csv.DictWriter(stream, fieldnames=["image", "decision", "reviewer", "note", "reasons"])
        writer.writeheader()
        for prediction in sorted(predictions, key=lambda row: (-len(row["review_reasons"]), row["image"])):
            writer.writerow({"image": prediction["image"], "decision": "pending", "reviewer": "", "note": "",
                             "reasons": ";".join(prediction["review_reasons"])})
    summary: dict[str, object] = {"status": "proposals_complete_review_pending", "images": len(predictions),
        "images_with_proposals": sum(bool(row["proposals"]) for row in predictions),
        "boxes": sum(len(row["proposals"]) for row in predictions),
        "class_counts": dict(Counter(box["label"] for row in predictions for box in row["proposals"])),
        "reviewed_images": 0, "training_authorized": False}
    (output / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    (output / "run-metadata.json").write_text(json.dumps({**metadata, "status": summary["status"]}, indent=2) + "\n")
    print(json.dumps({"event": "annotation_complete", **summary}), flush=True)


def main() -> None:
    parser: argparse.ArgumentParser = argparse.ArgumentParser(description=__doc__)
    for name in ("dataset", "manifest", "output", "model", "config"):
        parser.add_argument("--" + name, required=True, type=Path)
    args: argparse.Namespace = parser.parse_args()
    run(args.dataset.resolve(strict=True), args.manifest.resolve(strict=True), args.output.resolve(),
        args.model.resolve(strict=True), args.config.resolve(strict=True))


if __name__ == "__main__":
    main()
