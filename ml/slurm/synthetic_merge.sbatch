#!/bin/bash
#SBATCH --job-name=triptrace-synth-merge
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --mem=8G
#SBATCH --time=00:30:00
#SBATCH --output=triptrace-synth-merge-%j.out
#SBATCH --error=triptrace-synth-merge-%j.err
# Usage: sbatch --partition=compute ml/slurm/synthetic_merge.sbatch VENV OUTPUT CONFIG_JSON
set -euo pipefail
umask 077
cd "${SLURM_SUBMIT_DIR:?Submit from the repository root}"
"$1/bin/python" -I ml/synthetic/merge_shards.py --output "$2" --config "$3"
