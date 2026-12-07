"""Train the card-free RF-DETR baseline on one CUDA GPU.

Run with --help for required paths and training parameters. Dataset preparation
and the full cloud handoff are described in ml/README.md.
"""

import argparse
import json
import math
import platform
from importlib.metadata import version
from pathlib import Path
from typing import cast

import torch
from rfdetr import RFDETRMedium, RFDETRSmall
from rfdetr.config import TrainConfig

from training_dataset import create_training_layout, digest, verify_dataset


def git_revision(repo: Path) -> str:
    """Read the checked-out commit from .git; compute nodes may forbid running git itself."""
    git_dir: Path = repo / ".git"
    if git_dir.is_file():
        pointer: str = git_dir.read_text().strip()
        if not pointer.startswith("gitdir: "):
            raise ValueError(f"Invalid Git directory pointer in {git_dir}")
        git_dir = (repo / pointer.removeprefix("gitdir: ")).resolve(strict=True)
    head: str = (git_dir / "HEAD").read_text().strip()
    if not head.startswith("ref: "):
        return head
    reference: str = head.removeprefix("ref: ")
    common_file: Path = git_dir / "commondir"
    common_dir: Path = git_dir
    if common_file.is_file():
        common_dir = (git_dir / common_file.read_text().strip()).resolve(strict=True)
    for directory in dict.fromkeys((git_dir, common_dir)):
        loose: Path = directory / reference
        if loose.is_file():
            return loose.read_text().strip()
        packed: Path = directory / "packed-refs"
        if packed.is_file():
            for line in packed.read_text().splitlines():
                if line.endswith(" " + reference):
                    return line.split()[0]
    raise ValueError(f"Cannot resolve git reference {reference} in {repo}")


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


MODELS = {"small": RFDETRSmall, "medium": RFDETRMedium}


def train_model(weights: Path, resolution: int, configuration: TrainConfig, checkpoint: Path | None, model_size: str = "small") -> None:
    """Run RF-DETR with the validated configuration and an explicit checkpoint reference."""
    model = MODELS[model_size](resolution=resolution, device="cuda", pretrain_weights=str(weights))
    model.train(**configuration.model_dump(exclude={"resume"}), resume=str(checkpoint) if checkpoint is not None else None)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path, help="New output directory on persistent storage")
    parser.add_argument("--weights", required=True, type=Path, help="Local official RF-DETR pretrained checkpoint for --model")
    parser.add_argument("--model", choices=sorted(MODELS), default="small", help="RF-DETR size (default small)")
    parser.add_argument("--config", required=True, type=Path, help="Explicit JSON training configuration")
    return parser.parse_args()


def main() -> None:
    args: argparse.Namespace = parse_args()
    dataset: Path = args.dataset.resolve(strict=True)
    output: Path = args.output.resolve()
    config_path: Path = args.config.resolve(strict=True)
    resolution, configuration = load_configuration(config_path, output)
    hashes: dict[str, str] = verify_dataset(dataset)
    print(f"Verified {len(json.loads((dataset / 'train.json').read_text()))} training and 105 validation images: {dataset}", flush=True)
    if output.exists():
        raise FileExistsError(f"Output already exists: {output}; choose a new directory")
    if output == dataset or dataset in output.parents or output in dataset.parents:
        raise ValueError("Output and dataset must be separate directories")

    weights: Path = args.weights.resolve(strict=True)
    if not weights.is_file():
        raise ValueError(f"Pretrained weights are not a file: {weights}")
    require_cuda()
    repo: Path = Path(__file__).resolve().parents[2]
    revision: str = git_revision(repo)
    output.mkdir(parents=True)
    metadata: dict[str, object] = {
        "git_revision": revision,
        "git_status_porcelain": "not checked; compute nodes may forbid git, so trainer and dataset tool hashes are recorded",
        "python": platform.python_version(),
        "rfdetr": version("rfdetr"), "torch": torch.__version__, "cuda_runtime": torch.version.cuda,
        "gpu": torch.cuda.get_device_name(0), "dataset_sha256": hashes,
        "dataset": str(dataset), "weights": str(weights), "model": args.model, "resolution": resolution,
        "requested_config_sha256": digest(config_path),
        "trainer_sha256": digest(Path(__file__)),
        "dataset_tools_sha256": digest(Path(__file__).with_name("training_dataset.py")),
        "pretrained_weights_sha256": digest(weights),
    }
    (output / "run-metadata.json").write_text(json.dumps(metadata, indent=2) + "\n")
    (output / "requested-config.json").write_text(config_path.read_text())
    create_training_layout(dataset, output)
    train_model(weights, resolution, configuration, None, args.model)


if __name__ == "__main__":
    main()
