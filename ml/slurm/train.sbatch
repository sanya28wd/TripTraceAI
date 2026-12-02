#!/bin/bash
#SBATCH --job-name=triptrace-train
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=8
#SBATCH --mem=32G
#SBATCH --time=04:00:00
#SBATCH --gres=gpu:1
#SBATCH --output=triptrace-train-%j.out
#SBATCH --error=triptrace-train-%j.err
set -euo pipefail

if [[ $# -ne 4 ]]; then
  echo "Usage: sbatch --partition=GPU_PARTITION ml/slurm/train.sbatch DATASET NEW_OUTPUT_DIR WEIGHTS CONFIG_JSON" >&2
  exit 2
fi
cd "${SLURM_SUBMIT_DIR:?Submit from the repository root}"
export OMP_NUM_THREADS="${SLURM_CPUS_PER_TASK:?CPU allocation is required}"
export PYTHONUNBUFFERED=1
srun ml/.venv/bin/python ml/scripts/train_detector.py \
  --dataset "$1" --output "$2" --weights "$3" --config "$4"
