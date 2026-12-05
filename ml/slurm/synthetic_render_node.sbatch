#!/bin/bash
#SBATCH --job-name=triptrace-synth-node
#SBATCH --nodes=1
#SBATCH --ntasks=1
#SBATCH --mem=200G
#SBATCH --time=08:00:00
#SBATCH --output=triptrace-synth-node-%j.out
# Renders images FIRST..LAST on one whole node, PARALLEL images at a time
# (resumable: images with a meta file are skipped). For big_compute, whose QOS
# needs at least 128 cores per job and whose nodes have no git. Usage (from the
# repository root):
#   sbatch -p big_compute --qos=qos_big_compute -c 128 ml/slurm/synthetic_render_node.sbatch \
#          VENV BLENDER_DIR ASSETS_DIR OUTPUT CONFIG_JSON FIRST LAST [PARALLEL]
set -euo pipefail
umask 077
if [[ $# -ne 7 && $# -ne 8 ]]; then
  echo "Usage: ... synthetic_render_node.sbatch VENV BLENDER_DIR ASSETS_DIR OUTPUT CONFIG_JSON FIRST LAST [PARALLEL]" >&2
  exit 2
fi
cd "${SLURM_SUBMIT_DIR:?Submit from the repository root}"
venv=$1 blender_dir=$2 assets=$3 output=$4 config=$5 first=$6 last=$7 parallel=${8:-8}
export GIT_PYTHON_REFRESH=quiet  # BlenderProc imports GitPython; big_compute nodes have no git
export PYTHONUNBUFFERED=1
tmp="${TMPDIR:-/tmp}/triptrace-synth-node-${SLURM_JOB_ID:-local}"
mkdir -p "$output/logs" "$tmp"
render_one() {
  local i stem
  i=$1 stem=$(printf '%05d' "$1")
  [[ -f "$output/meta/$stem.json" ]] && return 0
  if "$venv/bin/blenderproc" run --blender-install-path "$blender_dir" --temp-dir "$tmp/$stem" \
      ml/synthetic/render_cabin_scene.py --config "$config" --assets "$assets" --output "$output" --index "$i" --cpu \
      > "$output/logs/$stem.log" 2>&1; then
    echo "ok $stem"
  else
    echo "FAILED $stem (see $output/logs/$stem.log)"
  fi
  rm -rf "${tmp:?}/$stem"
}
export -f render_one
export venv blender_dir assets output config tmp
seq "$first" "$last" | xargs -P "$parallel" -I{} bash -c 'render_one {}'
echo "done $first-$last: $(ls "$output/meta" | wc -l) meta files in $output"
