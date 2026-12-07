#!/usr/bin/env bash
set -euo pipefail

cd "${1:?Pass the EC2 checkout path}"
git fetch --quiet origin refs/heads/main:refs/remotes/origin/main
target=$(git rev-parse origin/main)
current=$(git rev-parse HEAD)
if [[ "$target" == "$current" ]]; then exit 0; fi

if ! git merge-base --is-ancestor "$current" "$target"; then
    echo "Waiting for main to contain deployed commit $current."
    exit 0
fi

runs=$(curl --silent --show-error --fail --retry 2 --max-time 20 \
    "https://api.github.com/repos/sanya28wd/TripTraceAI/actions/workflows/deployment-ci.yml/runs?branch=main&event=push&head_sha=$target&per_page=5") || exit 1
if ! jq -e --arg sha "$target" '.workflow_runs | any(.head_sha == $sha and .head_branch == "main" and .event == "push" and .conclusion == "success")' <<< "$runs" >/dev/null; then
    echo "Waiting for successful Deployment CI on main at $target."
    exit 0
fi

compose() {
    sudo -n docker compose -f compose.yaml -f compose.aws.yaml "$@"
}

deploy() {
    git switch --quiet --detach "$1" &&
        compose up -d --build --wait --wait-timeout 150 &&
        compose exec -T edge wget -qO- http://web:8080/health
}

if deploy "$target"; then
    echo "Deployed main at $target."
else
    echo "Deployment failed for $target. Restoring $current." >&2
    deploy "$current"
    exit 1
fi
