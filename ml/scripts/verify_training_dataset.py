"""Verify the prepared card-free dataset without starting a training run."""

import argparse
import json
from pathlib import Path

from training_dataset import verify_dataset


def main() -> None:
    parser: argparse.ArgumentParser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--dataset", required=True, type=Path)
    args: argparse.Namespace = parser.parse_args()
    print(json.dumps(verify_dataset(args.dataset.resolve(strict=True)), indent=2))


if __name__ == "__main__":
    main()
