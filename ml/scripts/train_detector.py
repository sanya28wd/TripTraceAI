"""Train the card-free RF-DETR baseline on one CUDA GPU.

Run with --help for required paths and training parameters. Dataset preparation
and the full cloud handoff are described in ml/README.md.
"""

import argparse
import hashlib
import json
import math
import platform
import subprocess
from importlib.metadata import version
from pathlib import Path
from typing import TypedDict, cast

import torch
import yaml
from rfdetr import RFDETRSmall
from rfdetr.config import TrainConfig


class SplitRow(TypedDict):
    image: str
    sha256: str
    label: str
    label_sha256: str
    capture_session: str


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify_dataset(dataset: Path) -> dict[str, str]:
    """Verify every training and validation image and label against its manifest."""
    names: list[str] = ["smartphone", "laptop", "suitcase", "wallet", "backpack", "clothing", "keys", "glasses", "handbag"]
    schema: object = yaml.safe_load((dataset / "data.yaml").read_text())
    if schema != {"train": "images/train", "val": "images/val", "nc": 9, "names": names}:
        raise ValueError(f"{dataset / 'data.yaml'}: expected the nine-class card-free schema from the dataset builder")
    mapping: object = json.loads((dataset / "source-to-local-class-id.json").read_text())
    if mapping != {str(source_id): local_id for local_id, source_id in enumerate((0, 1, 3, 4, 5, 6, 7, 8, 9))}:
        raise ValueError(f"{dataset}: source-to-local class mapping differs from the approved card-free mapping")
    hashes: dict[str, str] = {}
    seen_hashes: set[str] = set()
    seen_sessions: set[str] = set()
    for manifest_name, image_split, expected_count in (("train.json", "train", 543), ("validation.json", "val", 105)):
        manifest: Path = dataset / manifest_name
        rows: list[SplitRow] = json.loads(manifest.read_text())
        if len(rows) != expected_count:
            raise ValueError(f"{manifest}: expected {expected_count} rows, got {len(rows)}")
        expected_images: set[str] = set()
        expected_labels: set[str] = set()
        split_hashes: set[str] = set()
        sessions: set[str] = set()
        for row in rows:
            image: Path = dataset / "images" / image_split / Path(row["image"]).name
            label: Path = dataset / row["label"]
            if label.parent != dataset / "labels" / image_split:
                raise ValueError(f"Unexpected label path: {label}")
            if image.name in expected_images or label.name in expected_labels:
                raise ValueError(f"Duplicate image or label in {manifest}: {image.name}, {label.name}")
            expected_images.add(image.name)
            expected_labels.add(label.name)
            split_hashes.add(row["sha256"])
            sessions.add(row["capture_session"])
            for path, expected in ((image, row["sha256"]), (label, row["label_sha256"])):
                if digest(path) != expected:
                    raise ValueError(f"SHA-256 mismatch: {path}")
            for line_number, line in enumerate(label.read_text().splitlines(), 1):
                fields: list[str] = line.split()
                if len(fields) != 5 or not fields[0].isdigit() or not 0 <= int(fields[0]) < 9:
                    raise ValueError(f"{label}:{line_number}: expected a class ID 0–8 and four YOLO coordinates")
                coordinates: list[float] = [float(value) for value in fields[1:]]
                if any(not math.isfinite(value) or not 0 <= value <= 1 for value in coordinates) or min(coordinates[2:]) <= 0:
                    raise ValueError(f"{label}:{line_number}: invalid normalized YOLO box: {coordinates}")
        for folder, expected in ((dataset / "images" / image_split, expected_images), (dataset / "labels" / image_split, expected_labels)):
            actual: set[str] = {path.name for path in folder.iterdir() if path.is_file()}
            if actual != expected:
                raise ValueError(f"Unexpected or missing files in {folder}: {sorted(actual ^ expected)}")
        hashes[manifest_name] = digest(manifest)
        if seen_hashes & split_hashes or seen_sessions & sessions:
            raise ValueError(f"{manifest}: image bytes or capture sessions overlap across training and validation")
        seen_hashes.update(split_hashes)
        seen_sessions.update(sessions)
    hashes["data.yaml"] = digest(dataset / "data.yaml")
    hashes["source-to-local-class-id.json"] = digest(dataset / "source-to-local-class-id.json")
    return hashes


def load_configuration(path: Path, output: Path) -> tuple[int, TrainConfig]:
    """Validate an explicit, portable run configuration with RF-DETR's pinned schema."""
    raw: object = json.loads(path.read_text())
    if not isinstance(raw, dict) or any(not isinstance(key, str) for key in raw):
        raise ValueError(f"{path}: expected a JSON object with string keys")
    settings: dict[str, object] = cast(dict[str, object], raw)
    required: set[str] = {"resolution", "epochs", "batch_size", "grad_accum_steps", "num_workers", "seed",
                          "lr", "lr_encoder", "warmup_epochs", "early_stopping", "early_stopping_patience"}
    forbidden: set[str] = {"dataset_dir", "dataset_file", "output_dir", "resume", "device", "accelerator", "devices", "num_nodes"}
    if required - settings.keys() or forbidden & settings.keys():
        raise ValueError(f"{path}: missing settings {sorted(required - settings.keys())}; reserved settings {sorted(forbidden & settings.keys())}")
    resolution: object = settings["resolution"]
    if type(resolution) is not int or resolution < 32 or resolution % 32:
        raise ValueError(f"{path}: resolution must be a positive multiple of 32")
    configuration: TrainConfig = TrainConfig.model_validate({
        **{key: value for key, value in settings.items() if key != "resolution"},
        "dataset_dir": str(output / "dataset-layout"), "output_dir": str(output), "dataset_file": "yolo",
        "accelerator": "gpu", "devices": 1, "num_nodes": 1,
    }, strict=True)
    if configuration.epochs < 1 or configuration.num_workers < 0 or configuration.seed is None or configuration.seed < 0:
        raise ValueError(f"{path}: epochs must be positive; workers and seed must be nonnegative")
    if not 0 <= configuration.warmup_epochs < configuration.epochs:
        raise ValueError(f"{path}: warmup_epochs must be nonnegative and smaller than epochs")
    for name, value in (("lr", configuration.lr), ("lr_encoder", configuration.lr_encoder)):
        if not math.isfinite(value) or value <= 0:
            raise ValueError(f"{path}: {name} must be finite and positive")
    return resolution, configuration


def require_cuda() -> None:
    """Exercise the allocated CUDA device before creating a run directory."""
    if not torch.cuda.is_available() or torch.cuda.device_count() != 1:
        raise RuntimeError("Expose exactly one working CUDA GPU through Slurm; check the NVIDIA driver and PyTorch build")
    if not torch.cuda.is_bf16_supported(including_emulation=False):
        raise RuntimeError("The training configuration requires native BF16 support; request an A100, H100 or H200 GPU")
    probe: torch.Tensor = torch.ones((32, 32), device="cuda")
    (probe @ probe).sum().item()
    torch.cuda.synchronize()


def train_model(weights: Path, resolution: int, configuration: TrainConfig, checkpoint: Path | None) -> None:
    """Run RF-DETR with the validated configuration and an explicit checkpoint reference."""
    model: RFDETRSmall = RFDETRSmall(resolution=resolution, device="cuda", pretrain_weights=str(weights))
    model.train(**configuration.model_dump(exclude={"resume"}), resume=str(checkpoint) if checkpoint is not None else None)


def create_training_layout(dataset: Path, output: Path) -> Path:
    """Create RF-DETR's layout with hard links and explicit paths inside its root."""
    if dataset.stat().st_dev != output.stat().st_dev:
        raise ValueError("Dataset and output must share a filesystem for the RF-DETR hard-link layout")
    layout: Path = output / "dataset-layout"
    for split in ("train", "val"):
        for kind in ("images", "labels"):
            destination: Path = layout / split / kind
            destination.mkdir(parents=True)
            for source in sorted((dataset / kind / split).iterdir()):
                (destination / source.name).hardlink_to(source)
    schema: dict[str, object] = cast(dict[str, object], yaml.safe_load((dataset / "data.yaml").read_text()))
    (layout / "data.yaml").write_text(yaml.safe_dump({**schema, "train": "train/images", "val": "val/images"}, sort_keys=False))
    return layout


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path, help="New output directory on persistent storage")
    parser.add_argument("--weights", required=True, type=Path, help="Local official RF-DETR Small pretrained checkpoint")
    parser.add_argument("--config", required=True, type=Path, help="Explicit JSON training configuration")
    return parser.parse_args()


def main() -> None:
    args: argparse.Namespace = parse_args()
    dataset: Path = args.dataset.resolve(strict=True)
    output: Path = args.output.resolve()
    config_path: Path = args.config.resolve(strict=True)
    resolution, configuration = load_configuration(config_path, output)
    hashes: dict[str, str] = verify_dataset(dataset)
    print(f"Verified 543 training and 105 validation images: {dataset}", flush=True)
    if output.exists():
        raise FileExistsError(f"Output already exists: {output}; choose a new directory")
    if output == dataset or dataset in output.parents or output in dataset.parents:
        raise ValueError("Output and dataset must be separate directories")

    weights: Path = args.weights.resolve(strict=True)
    if not weights.is_file():
        raise ValueError(f"Pretrained weights are not a file: {weights}")
    require_cuda()
    repo: Path = Path(__file__).resolve().parents[2]
    revision: str = subprocess.run(["git", "rev-parse", "HEAD"], cwd=repo, check=True, capture_output=True, text=True).stdout.strip()
    status: str = subprocess.run(["git", "status", "--porcelain"], cwd=repo, check=True, capture_output=True, text=True).stdout
    output.mkdir(parents=True)
    metadata: dict[str, object] = {
        "git_revision": revision, "git_status_porcelain": status, "python": platform.python_version(),
        "rfdetr": version("rfdetr"), "torch": torch.__version__, "cuda_runtime": torch.version.cuda,
        "gpu": torch.cuda.get_device_name(0), "dataset_sha256": hashes,
        "dataset": str(dataset), "weights": str(weights), "resolution": resolution,
        "requested_config_sha256": digest(config_path),
        "trainer_sha256": digest(Path(__file__)),
        "pretrained_weights_sha256": digest(weights),
    }
    (output / "run-metadata.json").write_text(json.dumps(metadata, indent=2) + "\n")
    (output / "requested-config.json").write_text(config_path.read_text())
    create_training_layout(dataset, output)
    train_model(weights, resolution, configuration, None)


if __name__ == "__main__":
    main()
