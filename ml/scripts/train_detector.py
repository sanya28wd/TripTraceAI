"""Train the card-free RF-DETR baseline on one CUDA GPU.

Run with --help for required paths and training parameters. Dataset preparation
and the full cloud handoff are described in ml/README.md.
"""

import argparse
import hashlib
import json
import platform
import subprocess
from importlib.metadata import version
from pathlib import Path
from typing import TypedDict

import torch
from rfdetr import RFDETRSmall


class SplitRow(TypedDict):
    image: str
    sha256: str
    label: str
    label_sha256: str


def digest(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def verify_dataset(dataset: Path) -> dict[str, str]:
    """Verify every training and validation image and label against its manifest."""
    hashes: dict[str, str] = {}
    for manifest_name, image_split, expected_count in (("train.json", "train", 543), ("validation.json", "val", 105)):
        manifest: Path = dataset / manifest_name
        rows: list[SplitRow] = json.loads(manifest.read_text())
        if len(rows) != expected_count:
            raise ValueError(f"{manifest}: expected {expected_count} rows, got {len(rows)}")
        expected_images: set[str] = set()
        expected_labels: set[str] = set()
        for row in rows:
            image: Path = dataset / "images" / image_split / Path(row["image"]).name
            label: Path = dataset / row["label"]
            if label.parent != dataset / "labels" / image_split:
                raise ValueError(f"Unexpected label path: {label}")
            if image.name in expected_images or label.name in expected_labels:
                raise ValueError(f"Duplicate image or label in {manifest}: {image.name}, {label.name}")
            expected_images.add(image.name)
            expected_labels.add(label.name)
            for path, expected in ((image, row["sha256"]), (label, row["label_sha256"])):
                if digest(path) != expected:
                    raise ValueError(f"SHA-256 mismatch: {path}")
        for folder, expected in ((dataset / "images" / image_split, expected_images), (dataset / "labels" / image_split, expected_labels)):
            actual: set[str] = {path.name for path in folder.iterdir() if path.is_file()}
            if actual != expected:
                raise ValueError(f"Unexpected or missing files in {folder}: {sorted(actual ^ expected)}")
        hashes[manifest_name] = digest(manifest)
    hashes["data.yaml"] = digest(dataset / "data.yaml")
    hashes["source-to-local-class-id.json"] = digest(dataset / "source-to-local-class-id.json")
    return hashes


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path, help="New output directory on persistent storage")
    parser.add_argument("--weights", required=True, type=Path, help="Local official RF-DETR Small pretrained checkpoint")
    parser.add_argument("--epochs", required=True, type=int)
    parser.add_argument("--batch-size", required=True, type=int)
    parser.add_argument("--grad-accum-steps", required=True, type=int)
    parser.add_argument("--workers", required=True, type=int)
    parser.add_argument("--seed", required=True, type=int)
    parser.add_argument("--verify-only", action="store_true", help="Check the dataset without training")
    return parser.parse_args()


def main() -> None:
    args: argparse.Namespace = parse_args()
    dataset: Path = args.dataset.resolve(strict=True)
    output: Path = args.output.resolve()
    if args.epochs < 1 or args.batch_size < 1 or args.grad_accum_steps < 1 or args.workers < 0 or args.seed < 0:
        raise ValueError("epochs, batch size and accumulation must be positive; workers and seed must be nonnegative")
    hashes: dict[str, str] = verify_dataset(dataset)
    print(f"Verified 543 training and 105 validation images: {dataset}", flush=True)
    if args.verify_only:
        return
    if output.exists():
        raise FileExistsError(f"Output already exists: {output}; choose a new directory")
    if output == dataset or dataset in output.parents or output in dataset.parents:
        raise ValueError("Output and dataset must be separate directories")

    weights: Path = args.weights.resolve(strict=True)
    if not weights.is_file():
        raise ValueError(f"Pretrained weights are not a file: {weights}")
    if not torch.cuda.is_available():
        raise RuntimeError("CUDA GPU is unavailable; check the NVIDIA driver and PyTorch CUDA installation")
    if torch.cuda.device_count() != 1:
        raise RuntimeError("Expose exactly one GPU using CUDA_VISIBLE_DEVICES for this baseline")
    repo: Path = Path(__file__).resolve().parents[2]
    revision: str = subprocess.run(["git", "rev-parse", "HEAD"], cwd=repo, check=True, capture_output=True, text=True).stdout.strip()
    status: str = subprocess.run(["git", "status", "--porcelain"], cwd=repo, check=True, capture_output=True, text=True).stdout
    output.mkdir(parents=True)
    metadata: dict[str, object] = {
        "git_revision": revision, "git_status_porcelain": status, "python": platform.python_version(),
        "rfdetr": version("rfdetr"), "torch": torch.__version__, "cuda_runtime": torch.version.cuda,
        "gpu": torch.cuda.get_device_name(0), "dataset_sha256": hashes,
        "epochs": args.epochs, "batch_size": args.batch_size, "grad_accum_steps": args.grad_accum_steps,
        "workers": args.workers, "seed": args.seed, "resolution": 512,
        "pretrained_weights_sha256": digest(weights),
    }
    (output / "run-metadata.json").write_text(json.dumps(metadata, indent=2) + "\n")
    # RF-DETR 1.9.4's class detection requires train/images and val/images.
    layout: Path = output / "dataset-layout"
    for split in ("train", "val"):
        (layout / split).mkdir(parents=True)
        for kind in ("images", "labels"):
            (layout / split / kind).symlink_to(dataset / kind / split, target_is_directory=True)
    (layout / "data.yaml").write_text((dataset / "data.yaml").read_text())
    model = RFDETRSmall(resolution=512, device="cuda", pretrain_weights=str(weights))
    model.train(dataset_dir=str(layout), dataset_file="yolo", output_dir=str(output), device="cuda",
                epochs=args.epochs, batch_size=args.batch_size, grad_accum_steps=args.grad_accum_steps,
                num_workers=args.workers, seed=args.seed, run_test=False, checkpoint_interval=1,
                tensorboard=False, wandb=False)


if __name__ == "__main__":
    main()
