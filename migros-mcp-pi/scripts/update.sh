#!/bin/sh
# Pulls main and rebuilds when this folder changed. Versions only change
# through reviewed Renovate PRs, so whatever is on main is approved.
# A failed smoke test puts the previous version back.
set -eu
cd "$(dirname "$0")/.."

git fetch --quiet origin main
if git diff --quiet HEAD FETCH_HEAD -- .; then
  git merge --ff-only --quiet FETCH_HEAD
  exit 0
fi

previous=$(git rev-parse HEAD)
echo "updating $(git rev-parse --short HEAD) -> $(git rev-parse --short FETCH_HEAD)"
git merge --ff-only --quiet FETCH_HEAD

healthy() {
  for _ in $(seq 1 30); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q migros-mcp)")" = healthy ] \
      && ./scripts/smoke.sh >/dev/null && return 0
    sleep 10
  done
  return 1
}

docker compose up -d --build --remove-orphans
if healthy; then
  docker image prune -f >/dev/null
  echo "update ok"
  exit 0
fi

echo "update failed, rolling back to $(git rev-parse --short "$previous")" >&2
git reset --hard --quiet "$previous"
docker compose up -d --build --remove-orphans
healthy && echo "rollback ok" >&2 || echo "rollback unhealthy too" >&2
exit 1
