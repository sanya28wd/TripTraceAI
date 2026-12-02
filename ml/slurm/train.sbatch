#!/bin/bash
#SBATCH --job-name=triptrace-train
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --mem=24G
#SBATCH --time=04:00:00
#SBATCH --gres=gpu:1
#SBATCH --output=triptrace-train-%j.out
#SBATCH --error=triptrace-train-%j.err
set -euo pipefail

if [[ $# -ne 8 ]]; then
  echo "Usage: sbatch --partition=GPU_PARTITION ml/slurm/train.sbatch DATASET NEW_OUTPUT_DIR WEIGHTS EPOCHS BATCH_SIZE GRAD_ACCUM_STEPS WORKERS SEED" >&2
  exit 2
fi
cd "${SLURM_SUBMIT_DIR:?Submit from the repository root}"
export OMP_NUM_THREADS="${SLURM_CPUS_PER_TASK:?CPU allocation is required}"
export PYTHONUNBUFFERED=1
srun ml/.venv/bin/python ml/scripts/train_detector.py \
  --dataset "$1" --output "$2" --weights "$3" \
  --epochs "$4" --batch-size "$5" --grad-accum-steps "$6" --workers "$7" --seed "$8"
