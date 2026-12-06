#!/bin/sh
# Pulls main and rebuilds when this folder changed. Versions only change
# through reviewed Renovate PRs, so whatever is on main is approved.
# A failed smoke test puts the previous version back.
#
# Runs nightly (migros-mcp-update.timer) or when the bot's /update command
# drops control/update-request (migros-mcp-update.path). Then it writes
# control/update-result.json, which the bot reports to the chat that asked.
set -eu
cd "$(dirname "$0")/.."

mkdir -p control
chat=""
if [ -f control/update-request ]; then
  chat=$(cat control/update-request)
  # Removed first: the path unit would start this script again otherwise.
  rm -f control/update-request
  case "$chat" in ''|*[!0-9-]*) chat="" ;; esac
fi

reported=0
report() {
  reported=1
  [ -n "$chat" ] || return 0
  printf '{"chatId":%s,"outcome":"%s","detail":"%s","finishedAt":"%s"}\n' \
    "$chat" "$1" "$2" "$(date -Iseconds)" > control/update-result.json.tmp
  mv control/update-result.json.tmp control/update-result.json
}
trap 'status=$?; [ "$reported" = 1 ] || report failed "exit $status"' EXIT

git fetch --quiet origin main
if git diff --quiet HEAD FETCH_HEAD -- .; then
  git merge --ff-only --quiet FETCH_HEAD
  report unchanged "$(git rev-parse --short HEAD)"
  exit 0
fi

previous=$(git rev-parse HEAD)
change="$(git rev-parse --short HEAD) -> $(git rev-parse --short FETCH_HEAD)"
echo "updating $change"
git merge --ff-only --quiet FETCH_HEAD

healthy() {
  for _ in $(seq 1 "${HEALTH_TRIES:-30}"); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$(docker compose ps -q migros-mcp)")" = healthy ] \
      && ./scripts/smoke.sh >/dev/null && return 0
    sleep "${HEALTH_WAIT:-10}"
  done
  return 1
}

docker compose up -d --build --remove-orphans
if healthy; then
  docker image prune -f >/dev/null
  echo "update ok"
  report updated "$change"
  exit 0
fi

echo "update failed, rolling back to $(git rev-parse --short "$previous")" >&2
git reset --hard --quiet "$previous"
docker compose up -d --build --remove-orphans
if healthy; then
  echo "rollback ok" >&2
  report rolled_back "$change"
else
  echo "rollback unhealthy too" >&2
  report failed "rollback unhealthy"
fi
exit 1
