#!/bin/bash
#SBATCH --job-name=triptrace-synth-render
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --cpus-per-task=4
#SBATCH --mem=32G
#SBATCH --time=04:00:00
#SBATCH --output=triptrace-synth-render-%A_%a.out
#SBATCH --error=triptrace-synth-render-%A_%a.err
# Renders this array task's share of the config's images (resumable: finished
# images are skipped). Usage (from the repository root):
#   GPU: sbatch --partition=GPU_PARTITION --gres=gpu:1 --array=0-5%3 ml/slurm/synthetic_render.sbatch VENV BLENDER_DIR ASSETS_DIR OUTPUT CONFIG_JSON [FIRST LAST]
#   CPU: sbatch --partition=compute --cpus-per-task=16 --export=ALL,RENDER_DEVICE=cpu --array=0-9 ml/slurm/synthetic_render.sbatch ...
#        (about 2 minutes per image with 16 cores; avoids the shared GPU limit)
set -euo pipefail
umask 077
if [[ $# -ne 5 && $# -ne 7 ]]; then
  echo "Usage: ... synthetic_render.sbatch VENV BLENDER_DIR ASSETS_DIR OUTPUT CONFIG_JSON [FIRST LAST]" >&2
  exit 2
fi
cd "${SLURM_SUBMIT_DIR:?Submit from the repository root}"
venv=$1 blender_dir=$2 assets=$3 output=$4 config=$5
total=$("$venv/bin/python" -I -c 'import json,sys; print(json.load(open(sys.argv[1]))["images"])' "$config")
if [[ $# -eq 7 ]]; then
  first=$6 last=$7
else
  tasks=${SLURM_ARRAY_TASK_COUNT:-1} task=${SLURM_ARRAY_TASK_ID:-0}
  per=$(( (total + tasks - 1) / tasks ))
  first=$(( task * per )) last=$(( (task + 1) * per - 1 ))
  (( last >= total )) && last=$(( total - 1 ))
fi
export OMP_NUM_THREADS="${SLURM_CPUS_PER_TASK:-4}"
export PYTHONUNBUFFERED=1
# BlenderProc imports GitPython, which fails on nodes without git (big_compute).
export GIT_PYTHON_REFRESH=quiet
tmp="${TMPDIR:-/tmp}/triptrace-synth-${SLURM_JOB_ID:-local}-${SLURM_ARRAY_TASK_ID:-0}"
mkdir -p "$output/logs" "$tmp"
device_args=()
if [[ "${RENDER_DEVICE:-gpu}" == cpu ]]; then
  device_args=(--cpu)
else
  nvidia-smi --query-gpu=name,driver_version --format=csv,noheader || true
fi
failed=0
for i in $(seq "$first" "$last"); do
  stem=$(printf '%05d' "$i")
  [[ -s "$output/meta/$stem.json" ]] && continue
  start=$(date +%s)
  if "$venv/bin/blenderproc" run --blender-install-path "$blender_dir" --temp-dir "$tmp" \
      ml/synthetic/render_cabin_scene.py --config "$config" --assets "$assets" --output "$output" --index "$i" ${device_args[@]+"${device_args[@]}"} \
      > "$output/logs/$stem.log" 2>&1; then
    echo "image $stem ok in $(( $(date +%s) - start ))s: $(tail -n 1 "$output/logs/$stem.log")"
  else
    failed=$(( failed + 1 ))
    echo "image $stem FAILED after $(( $(date +%s) - start ))s; see $output/logs/$stem.log" >&2
  fi
done
rm -rf "$tmp"
echo "task done: images $first-$last, failures=$failed"
