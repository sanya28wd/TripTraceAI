#!/bin/bash
#SBATCH --job-name=triptrace-synth-setup
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --mem=16G
#SBATCH --time=03:00:00
#SBATCH --output=triptrace-synth-setup-%j.out
#SBATCH --error=triptrace-synth-setup-%j.err
# Downloads licence-filtered assets and installs Blender 4.2 for BlenderProc.
# Needs network access. Usage (from the repository root):
#   sbatch --partition=compute ml/slurm/synthetic_setup.sbatch VENV BLENDER_DIR ASSETS_DIR CONFIG_JSON
set -euo pipefail
umask 077
if [[ $# -ne 4 ]]; then
  echo "Usage: sbatch --partition=compute ml/slurm/synthetic_setup.sbatch VENV BLENDER_DIR ASSETS_DIR CONFIG_JSON" >&2
  exit 2
fi
cd "${SLURM_SUBMIT_DIR:?Submit from the repository root}"
venv=$1 blender_dir=$2 assets=$3 config=$4
mkdir -p "$blender_dir" "$assets/home"
export PYTHONUNBUFFERED=1
# Objaverse caches under ~/.objaverse: keep it in the assets directory, not $HOME.
HOME="$assets/home" "$venv/bin/python" -I ml/synthetic/fetch_assets.py --config "$config" --assets "$assets" --processes "$SLURM_CPUS_PER_TASK"
"$venv/bin/blenderproc" pip install pillow --blender-install-path "$blender_dir"
echo "setup complete"
