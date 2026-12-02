#!/bin/bash
#SBATCH --job-name=triptrace-data
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --mem=8G
#SBATCH --time=01:00:00
#SBATCH --output=triptrace-data-%j.out
#SBATCH --error=triptrace-data-%j.err
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: sbatch --partition=PARTITION ml/slurm/prepare.sbatch SOURCE NEW_DATASET_DIR" >&2
  exit 2
fi
cd "${SLURM_SUBMIT_DIR:?Submit from the repository root}"
srun data/.venv/bin/python data/scripts/build_card_free_leftincar.py "$1" "$2"
