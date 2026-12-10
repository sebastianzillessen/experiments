#!/bin/sh
# Pulls main and rebuilds when this folder changed. Versions only change
# through reviewed Renovate PRs, so whatever is on main is approved.
# A failed build or smoke test puts the last working version back.
#
# Runs nightly (migros-mcp-update.timer) or when the bot's /update command
# drops control/update-request (migros-mcp-update.path). Every run writes
# control/last-update.json (shown by /status), and control/update-result.json,
# which the bot reports: to the chat that asked for /update, or for a nightly
# run that changed or broke something, to every allowed user.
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
  json=$(printf '{"chatId":%s,"outcome":"%s","detail":"%s","finishedAt":"%s"}' \
    "${chat:-null}" "$1" "$2" "$(date -Iseconds)")
  echo "$json" > control/last-update.json.tmp && mv control/last-update.json.tmp control/last-update.json
  [ -n "$chat" ] || [ "$1" != unchanged ] || return 0
  echo "$json" > control/update-result.json.tmp && mv control/update-result.json.tmp control/update-result.json
}
trap 'status=$?; [ "$reported" = 1 ] || report failed "exit $status"' EXIT

# The commit that last ran healthy, not merely the one checked out: an
# update that broke after the merge must not count as done.
deployed=$(cat control/deployed 2>/dev/null || git rev-parse HEAD)
short() { git rev-parse --short "$1"; }

git fetch --quiet origin main
if git diff --quiet "$deployed" FETCH_HEAD -- .; then
  git merge --ff-only --quiet FETCH_HEAD
  report unchanged "$(short HEAD)"
  exit 0
fi

change="$(short "$deployed") -> $(short FETCH_HEAD)"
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

if docker compose up -d --build --remove-orphans && healthy; then
  git rev-parse HEAD > control/deployed
  docker image prune -f >/dev/null
  echo "update ok"
  report updated "$change"
  exit 0
fi

echo "update failed, rolling back to $(short "$deployed")" >&2
git reset --hard --quiet "$deployed"
if docker compose up -d --build --remove-orphans && healthy; then
  echo "rollback ok" >&2
  report rolled_back "$change"
else
  echo "rollback unhealthy too" >&2
  report failed "rollback unhealthy"
fi
exit 1
