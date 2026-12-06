"""Resume an existing TripTrace RF-DETR run from its own full-state checkpoint."""

import argparse
import json
from datetime import datetime, timezone
from importlib.metadata import version
from pathlib import Path
from typing import cast

import torch
import yaml

from train_detector import load_configuration, require_cuda, train_model
from training_dataset import digest, verify_dataset


def verify_training_layout(dataset: Path, layout: Path) -> None:
    """Check the exact files and settings RF-DETR will load from an existing run."""
    source_schema: dict[str, object] = cast(dict[str, object], yaml.safe_load((dataset / "data.yaml").read_text()))
    settings: Path = layout / "data.yaml"
    loader_schema: object = yaml.safe_load(settings.read_text())
    if settings.resolve() != settings or loader_schema != {**source_schema, "train": "train/images", "val": "val/images"}:
        raise ValueError(f"Loader settings changed: {settings}; restore the original layout before resuming")
    for split in ("train", "val"):
        for kind in ("images", "labels"):
            source_dir: Path = dataset / kind / split
            actual_dir: Path = layout / split / kind
            names: set[str] = {path.name for path in source_dir.iterdir() if path.is_file()}
            if actual_dir.resolve() != actual_dir or names != {path.name for path in actual_dir.iterdir()}:
                raise ValueError(f"Loader contents changed: {actual_dir}; restore the original layout before resuming")
            for name in sorted(names):
                actual: Path = actual_dir / name
                if actual.is_symlink() or not actual.samefile(source_dir / name):
                    raise ValueError(f"Loader file is no longer linked to the verified dataset: {actual}")


def main() -> None:
    parser: argparse.ArgumentParser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--checkpoint", required=True, type=Path)
    args: argparse.Namespace = parser.parse_args()
    output: Path = args.output.resolve(strict=True)
    checkpoint: Path = args.checkpoint.resolve(strict=True)
    if checkpoint.parent != output or checkpoint.suffix != ".ckpt":
        raise ValueError(f"Choose a full-state .ckpt file from this run directory: {output}")
    metadata: dict[str, object] = cast(dict[str, object], json.loads((output / "run-metadata.json").read_text()))
    if metadata["rfdetr"] != version("rfdetr") or metadata["torch"] != torch.__version__:
        raise ValueError(f"RF-DETR or PyTorch version changed for run {output}; restore the recorded environment")
    if digest(Path(__file__).with_name("train_detector.py")) != metadata["trainer_sha256"]:
        raise ValueError(f"Trainer source changed for run {output}; restore the recorded trainer before resuming")
    if digest(Path(__file__).with_name("training_dataset.py")) != metadata["dataset_tools_sha256"]:
        raise ValueError(f"Dataset verification source changed for run {output}; restore the recorded source before resuming")
    dataset: Path = Path(cast(str, metadata["dataset"])).resolve(strict=True)
    weights: Path = Path(cast(str, metadata["weights"])).resolve(strict=True)
    configuration_path: Path = output / "requested-config.json"
    if digest(configuration_path) != metadata["requested_config_sha256"]:
        raise ValueError(f"Run settings changed: {configuration_path}; resume requires the original configuration")
    if verify_dataset(dataset) != metadata["dataset_sha256"] or digest(weights) != metadata["pretrained_weights_sha256"]:
        raise ValueError(f"Dataset or pretrained weights changed for run {output}")
    verify_training_layout(dataset, output / "dataset-layout")
    resolution, configuration = load_configuration(configuration_path, output)
    state: dict[str, object] = torch.load(checkpoint, map_location="cpu", weights_only=False)
    if not state.get("optimizer_states") or not state.get("lr_schedulers"):
        raise ValueError(f"Checkpoint lacks optimizer or scheduler state: {checkpoint}; select a full .ckpt file")
    epoch: int = int(cast(int, state["epoch"]))
    if epoch + 1 >= configuration.epochs:
        raise ValueError(f"Checkpoint already reached the configured {configuration.epochs} epochs: {checkpoint}")
    del state
    require_cuda()
    timestamp: str = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ")
    receipt: dict[str, object] = {"checkpoint": str(checkpoint), "sha256": digest(checkpoint), "saved_epoch": epoch}
    (output / f"resume-{timestamp}.json").write_text(json.dumps(receipt, indent=2) + "\n")
    train_model(weights, resolution, configuration, checkpoint)


if __name__ == "__main__":
    main()
