#!/bin/bash
#SBATCH --job-name=triptrace-vlm-pilot
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --mem=64G
#SBATCH --time=01:00:00
#SBATCH --gres=gpu:1
#SBATCH --output=triptrace-vlm-%j.out
#SBATCH --error=triptrace-vlm-%j.err
set -euo pipefail
umask 077

if [[ $# -ne 5 ]]; then
  echo "Usage: sbatch --partition=GPU_PARTITION ml/slurm/annotate_vlm.sbatch DATASET MANIFEST NEW_OUTPUT_DIR MODEL_DIR CONFIG_JSON" >&2
  exit 2
fi
cd "${SLURM_SUBMIT_DIR:?Submit from the repository root}"
export OMP_NUM_THREADS="${SLURM_CPUS_PER_TASK:?CPU allocation is required}"
export PYTHONUNBUFFERED=1
export HF_HUB_OFFLINE=1
export TRANSFORMERS_OFFLINE=1
export HF_HUB_DISABLE_IMPLICIT_TOKEN=1
srun ml/.venv/bin/python ml/scripts/propose_vlm_annotations.py \
  --dataset "$1" --manifest "$2" --output "$3" --model "$4" --config "$5"
