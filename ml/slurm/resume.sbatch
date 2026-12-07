#!/bin/bash
#SBATCH --job-name=triptrace-resume
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --mem=32G
#SBATCH --time=11:30:00
#SBATCH --gres=gpu:1
#SBATCH --output=triptrace-resume-%j.out
#SBATCH --error=triptrace-resume-%j.err
set -euo pipefail

if [[ $# -ne 2 ]]; then
  echo "Usage: sbatch --partition=GPU_PARTITION ml/slurm/resume.sbatch EXISTING_OUTPUT_DIR FULL_STATE_CHECKPOINT" >&2
  exit 2
fi
cd "${SLURM_SUBMIT_DIR:?Submit from the repository root}"
export OMP_NUM_THREADS="${SLURM_CPUS_PER_TASK:?CPU allocation is required}"
export PYTHONUNBUFFERED=1
srun ml/.venv/bin/python ml/scripts/resume_detector.py --output "$1" --checkpoint "$2"
