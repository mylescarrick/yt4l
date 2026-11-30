#!/usr/bin/env bash
# Runs one command against a deployment kept outside this repository:
#   scripts/deployment.sh ../my-deployments/production bun run deploy
#   scripts/deployment.sh ../my-deployments/production bunx void secret put ACCESS_AUD
# The directory holds deploy.env (non-secret settings: YT4L_NAME, YT4L_DOMAINS,
# CLOUDFLARE_ACCOUNT_ID, ...) and that deployment's void.lock.json. Credentials come from the
# caller's environment, never from the directory. The lock file is copied in for the command and
# copied back afterwards, even on failure, so resources Void records are not lost; any local
# development lock is restored.
set -euo pipefail
dir=$(cd "${1:?usage: scripts/deployment.sh <deployment directory> <command...>}" && pwd)
shift
(($#)) || { echo 'usage: scripts/deployment.sh <deployment directory> <command...>' >&2; exit 2; }
cd "$(dirname "$0")/.."
[[ -f "$dir/deploy.env" ]] || { echo "$dir has no deploy.env" >&2; exit 1; }

local_lock=$(mktemp)
had_local=0
if [[ -e void.lock.json ]]; then
  cp void.lock.json "$local_lock"
  had_local=1
fi
restore() {
  [[ -e void.lock.json ]] && cp void.lock.json "$dir/void.lock.json"
  if ((had_local)); then cp "$local_lock" void.lock.json; else rm -f void.lock.json; fi
  rm -f "$local_lock"
}
trap restore EXIT
if [[ -e "$dir/void.lock.json" ]]; then cp "$dir/void.lock.json" void.lock.json; else rm -f void.lock.json; fi

set -a
# shellcheck source=/dev/null
source "$dir/deploy.env"
set +a
"$@"
