"""Suggest item categories for supplied synthetic object boxes, without moving boxes.

Run only inside an allocated GPU job. The renderer's everyday_object box is the
localization source; Qwen sees a marked full frame and a tight enlarged crop in
separate calls. Agreement is a triage signal, not proof of category correctness.
All suggestions remain unverified and ineligible for training until audited.
Small or disputed objects are flagged explicitly. Non-target objects never become
negative training examples. Original labels, source images and prior runs remain
unchanged. Review crops, raw responses, manifests and summaries stay on the HPC.
"""

import argparse
import csv
import json
import os
from collections import Counter
from pathlib import Path
from typing import Literal, TypedDict, cast

import torch
from PIL import Image, ImageDraw
from transformers import BatchFeature, Qwen3VLForConditionalGeneration, Qwen3VLProcessor

from propose_vlm_annotations import Configuration, digest


class SourceBox(TypedDict):
    label: str
    xyxy: list[int]


class GroundTruth(TypedDict):
    image: str
    sha256: str
    capture_group: str
    source_scene_id: int
    boxes: list[SourceBox]


class Category(TypedDict):
    label: str
    description: str
    color: str | None
    visibility: Literal["clear", "partial", "uncertain"]


class Classification(TypedDict):
    object_id: str
    image: str
    source_sha256: str
    capture_group: str
    source_scene_id: int
    source_box_index: int
    source_xyxy: list[int]
    context_prediction: Category
    crop_prediction: Category
    suggested_label: str | None
    review_reasons: list[str]
    annotation_status: Literal["category_suggestions_pending_audit"]
    training_eligible: Literal[False]


def prompt(target: str, labels: list[str]) -> str:
    return (f"{target} Identify only the supplied target object. Choose a label from: {', '.join(labels)}, unknown. "
            "Use other_portable_item for an identifiable portable object outside the nine target classes. "
            "Use unknown when the pixels do not support a reliable object identity, especially for tiny blurry objects. "
            "Do not label a passenger, worn clothing, a child seat or a vehicle fixture as a loose item. "
            "Do not guess brand, model, ownership, lost status or hidden contents. Color must be visible, otherwise null. "
            'Return exactly JSON without markdown: {"label":"unknown","description":"brief visible evidence",'
            '"color":null,"visibility":"uncertain"}. Visibility must be clear, partial or uncertain.')


def parse_category(raw: str, labels: list[str], context: Path) -> Category:
    value: object = json.loads(raw)
    if not isinstance(value, dict) or set(value) != {"label", "description", "color", "visibility"}:
        raise ValueError(f"Expected exactly label, description, color and visibility in {context}")
    if (not isinstance(value["label"], str) or value["label"] not in labels + ["unknown"]
            or not isinstance(value["description"], str) or not value["description"].strip()
            or (value["color"] is not None and not isinstance(value["color"], str))
            or not isinstance(value["visibility"], str) or value["visibility"] not in {"clear", "partial", "uncertain"}):
        raise ValueError(f"Invalid category response in {context}: {value}")
    return cast(Category, value)


def infer_category(model: Qwen3VLForConditionalGeneration, processor: Qwen3VLProcessor,
                   image: Image.Image, text: str, config: Configuration, destination: Path) -> Category:
    messages: list[dict[str, object]] = [{"role": "user", "content": [
        {"type": "image", "image": image}, {"type": "text", "text": text}]}]
    inputs: BatchFeature = processor.apply_chat_template(messages, tokenize=True, add_generation_prompt=True,
        return_dict=True, return_tensors="pt").to("cuda")
    with torch.inference_mode():
        generated: torch.Tensor = model.generate(**inputs, max_new_tokens=config["max_new_tokens"],
                                                 do_sample=False, use_cache=True)
    tokens: torch.Tensor = generated[0, inputs["input_ids"].shape[-1]:]
    raw: str = processor.decode(tokens, skip_special_tokens=True).strip()
    destination.write_text(raw + "\n")
    if tokens.numel() >= config["max_new_tokens"]:
        raise ValueError(f"Category response reached the token budget; inspect {destination}")
    return parse_category(raw, config["classes"], destination)


def review_reasons(box: list[int], context: Category, crop: Category) -> list[str]:
    """Distinguish incomplete visibility from uncertainty about an object's identity."""
    reasons: list[str] = ["unverified_model_category"]
    if context["label"] != crop["label"]:
        reasons.append("context_crop_disagree")
    if min(box[2] - box[0], box[3] - box[1]) < 12:
        reasons.append("tiny_source_object")
    if context["visibility"] == "partial" or crop["visibility"] == "partial":
        reasons.append("partially_visible_object")
    if context["visibility"] == "uncertain" or crop["visibility"] == "uncertain":
        reasons.append("uncertain_object_identity")
    if context["label"] in {"unknown", "other_portable_item"} or crop["label"] in {"unknown", "other_portable_item"}:
        reasons.append("unknown_or_outside_detector_classes")
    if context["label"] == "clothing" or crop["label"] == "clothing":
        reasons.append("check_loose_versus_worn_clothing")
    return reasons


def candidate_label(box: list[int], context: Category, crop: Category) -> str | None:
    """Retain matching, identifiable partial objects as unverified review candidates."""
    nonblocking: set[str] = {"unverified_model_category", "partially_visible_object"}
    if set(review_reasons(box, context, crop)) <= nonblocking:
        return context["label"]
    return None


def save_sheets(output: Path, records: list[Classification]) -> None:
    """Save numbered close-ups for auditing without exporting any source images."""
    for start in range(0, len(records), 64):
        subset: list[Classification] = records[start:start + 64]
        sheet: Image.Image = Image.new("RGB", (1024, ((len(subset) + 7) // 8) * 164), "white")
        draw: ImageDraw.ImageDraw = ImageDraw.Draw(sheet)
        for offset, record in enumerate(subset):
            with Image.open(output / "crops" / f"{record['object_id']}.png") as source:
                crop: Image.Image = source.copy()
            crop.thumbnail((128, 128))
            left: int = offset % 8 * 128
            top: int = offset // 8 * 164
            sheet.paste(crop, (left, top))
            draw.text((left + 2, top + 130), record["object_id"], fill="black")
            draw.text((left + 2, top + 144), record["suggested_label"] or "REVIEW", fill="black")
        sheet.save(output / f"sheet-{start // 64 + 1:02}.png")


def run(dataset: Path, output: Path, model_path: Path, config_path: Path) -> None:
    config: Configuration = cast(Configuration, json.loads(config_path.read_text()))
    truth_path: Path = dataset / "synthetic-labels" / "ground-truth.jsonl"
    truth: list[GroundTruth] = [json.loads(line) for line in truth_path.read_text().splitlines()]
    if not os.environ.get("SLURM_JOB_ID") or not torch.cuda.is_available() or torch.cuda.device_count() != 1:
        raise RuntimeError("Request exactly one CUDA GPU through Slurm")
    if not torch.cuda.is_bf16_supported(including_emulation=False):
        raise RuntimeError("Qwen category inference requires native BF16")
    provenance: object = json.loads((model_path / "source.json").read_text())
    if provenance != {"model_id": config["model_id"], "revision": config["revision"]}:
        raise ValueError(f"Model provenance differs from the pinned configuration: {model_path}")
    for name, expected in config["weight_sha256"].items():
        if Path(name).name != name or digest(model_path / name) != expected:
            raise ValueError(f"Unexpected or changed model weight: {model_path / name}")
    count: int = sum(box["label"] == "everyday_object" for row in truth for box in row["boxes"])
    if count != 338:
        raise ValueError(f"Expected the imported 338-object synthetic release, got {count}")
    output.mkdir(parents=True, exist_ok=False)
    for folder in ("raw", "crops", "contexts"):
        (output / folder).mkdir()
    (output / "requested-config.json").write_bytes(config_path.read_bytes())
    metadata: dict[str, object] = {"status": "classification_started", "model": provenance,
        "ground_truth_sha256": digest(truth_path), "script_sha256": digest(Path(__file__)),
        "slurm_job_id": os.environ["SLURM_JOB_ID"], "objects": count, "training_authorized": False,
        "category_ground_truth": "not_provided; all generated categories require audit"}
    (output / "run-metadata.json").write_text(json.dumps(metadata, indent=2) + "\n")
    processor: Qwen3VLProcessor = Qwen3VLProcessor.from_pretrained(model_path, local_files_only=True)
    model: Qwen3VLForConditionalGeneration = Qwen3VLForConditionalGeneration.from_pretrained(
        model_path, local_files_only=True, dtype=torch.bfloat16, attn_implementation="sdpa").to("cuda").eval()
    context_prompt: str = prompt("The supplied target is outlined in yellow and marked TARGET in this full image.", config["classes"])
    crop_prompt: str = prompt("This is a tight enlarged crop of one renderer-labelled portable object.", config["classes"])
    records: list[Classification] = []
    with (output / "category-suggestions.jsonl").open("x") as stream:
        for row in truth:
            if not any(box["label"] == "everyday_object" for box in row["boxes"]):
                continue
            image_path: Path = (dataset / row["image"]).resolve(strict=True)
            if image_path.parent != dataset / "images" or digest(image_path) != row["sha256"]:
                raise ValueError(f"Source image path or SHA-256 mismatch: {image_path}")
            with Image.open(image_path) as original:
                image: Image.Image = original.convert("RGB")
            for box_index, box in enumerate(row["boxes"]):
                if box["label"] != "everyday_object":
                    continue
                left, top, right, bottom = box["xyxy"]
                if not 0 <= left < right <= image.width or not 0 <= top < bottom <= image.height:
                    raise ValueError(f"Invalid source box for {row['image']}: {box}")
                object_id: str = f"object-{len(records) + 1:03}"
                context: Image.Image = image.copy()
                draw: ImageDraw.ImageDraw = ImageDraw.Draw(context)
                draw.rectangle(tuple(box["xyxy"]), outline="yellow", width=1)
                draw.text((left, max(0, top - 12)), "TARGET", fill="yellow", stroke_width=1, stroke_fill="black")
                crop: Image.Image = image.crop((left, top, right, bottom))
                factor: float = min(512 / crop.width, 512 / crop.height)
                crop = crop.resize((max(1, round(crop.width * factor)), max(1, round(crop.height * factor))), Image.Resampling.BICUBIC)
                context.save(output / "contexts" / f"{object_id}.png")
                crop.save(output / "crops" / f"{object_id}.png")
                context_category: Category = infer_category(model, processor, context, context_prompt, config,
                    output / "raw" / f"{object_id}-context.json")
                crop_category: Category = infer_category(model, processor, crop, crop_prompt, config,
                    output / "raw" / f"{object_id}-crop.json")
                reasons: list[str] = review_reasons(box["xyxy"], context_category, crop_category)
                label: str | None = candidate_label(box["xyxy"], context_category, crop_category)
                record: Classification = {"object_id": object_id, "image": row["image"], "source_sha256": row["sha256"],
                    "capture_group": row["capture_group"], "source_scene_id": row["source_scene_id"],
                    "source_box_index": box_index, "source_xyxy": list(box["xyxy"]), "context_prediction": context_category,
                    "crop_prediction": crop_category, "suggested_label": label, "review_reasons": reasons,
                    "annotation_status": "category_suggestions_pending_audit", "training_eligible": False}
                records.append(record)
                stream.write(json.dumps(record) + "\n")
                stream.flush()
                print(json.dumps({"event": "synthetic_category_progress", "complete": len(records), "total": count,
                                  "agreement_candidate": label is not None}), flush=True)
    save_sheets(output, records)
    with (output / "category-review.csv").open("x", newline="") as stream:
        writer: csv.DictWriter[str] = csv.DictWriter(stream, fieldnames=["object_id", "suggested_label", "decision", "final_label", "reviewer", "note"])
        writer.writeheader()
        for record in records:
            writer.writerow({"object_id": record["object_id"], "suggested_label": record["suggested_label"] or "",
                             "decision": "pending", "final_label": "", "reviewer": "", "note": ""})
    summary: dict[str, object] = {"status": "category_suggestions_complete_audit_pending", "objects": len(records),
        "agreement_candidates": sum(row["suggested_label"] is not None for row in records),
        "suggested_categories": dict(Counter(row["suggested_label"] for row in records if row["suggested_label"] is not None)),
        "needs_closer_review": sum(row["suggested_label"] is None for row in records), "reviewed_objects": 0,
        "training_authorized": False, "boxes": "provided renderer ground truth; unchanged"}
    (output / "summary.json").write_text(json.dumps(summary, indent=2) + "\n")
    (output / "run-metadata.json").write_text(json.dumps({**metadata, "status": summary["status"]}, indent=2) + "\n")
    print(json.dumps({"event": "synthetic_categories_complete", **summary}), flush=True)


def main() -> None:
    parser: argparse.ArgumentParser = argparse.ArgumentParser(description=__doc__)
    for name in ("dataset", "output", "model", "config"):
        parser.add_argument("--" + name, required=True, type=Path)
    args: argparse.Namespace = parser.parse_args()
    run(args.dataset.resolve(strict=True), args.output.resolve(), args.model.resolve(strict=True), args.config.resolve(strict=True))


if __name__ == "__main__":
    main()
