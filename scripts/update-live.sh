#!/usr/bin/env bash
# Brings workflows/lead-flow.json into the running n8n without losing what was set
# up there by hand (see merge-live.jq). A plain import would overwrite it.
#
#   scripts/update-live.sh                    update and publish
#   scripts/update-live.sh --dry-run          only show what would change
#   scripts/update-live.sh --restore <file>   put back a copy from backups/
#
# The workflow that was running is saved to backups/ first. n8n is restarted;
# booking-api keeps the events of those seconds and sends them afterwards.
# Needs jq and curl.
set -euo pipefail
cd "$(dirname "$0")/.."

ID=leadFlowBookings
WEBHOOK=http://127.0.0.1:5678/webhook/bookings

tmp=$(mktemp -d)
trap 'rm -r "$tmp"' EXIT

docker compose exec -T n8n n8n export:workflow --id="$ID" 2>/dev/null >"$tmp/live.json"
jq -e 'if type == "array" then .[0] else . end | .nodes | length > 0' "$tmp/live.json" >/dev/null ||
  { echo "cannot read the running workflow" >&2; exit 1; }

case ${1:-} in
  "" | --dry-run) jq --slurpfile live "$tmp/live.json" -f scripts/merge-live.jq workflows/lead-flow.json >"$tmp/new.json" ;;
  --restore) jq 'if type == "array" then .[0] else . end' "${2:?which file?}" >"$tmp/new.json" ;;
  *) echo "unknown option $1" >&2; exit 2 ;;
esac

if [ "${1:-}" = --dry-run ]; then
  nodes='if type == "array" then .[0] else . end | {nodes: (.nodes | sort_by(.name)), connections, settings}'
  diff -u --label running --label new <(jq -S "$nodes" "$tmp/live.json") <(jq -S "$nodes" "$tmp/new.json") && echo "nothing to change"
  exit 0
fi

mkdir -p backups
saved=backups/workflow-$(date +%Y%m%d-%H%M%S).json
cp "$tmp/live.json" "$saved"
echo "saved the running workflow to $saved"

docker compose exec -T n8n sh -c 'cat >/tmp/new.json && n8n import:workflow --input=/tmp/new.json; code=$?; rm /tmp/new.json; exit $code' <"$tmp/new.json" | tail -1
docker compose exec -T n8n n8n publish:workflow --id="$ID" >"$tmp/publish.log" 2>&1 || { cat "$tmp/publish.log" >&2; exit 1; }
docker compose restart n8n 2>/dev/null
docker compose up -d --wait 2>/dev/null

# An unsigned request is refused by the workflow itself, so 401 means it runs.
for _ in $(seq 60); do
  if [ "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$WEBHOOK")" = 401 ]; then
    echo "the workflow is running"
    exit 0
  fi
  sleep 1
done
echo "the workflow does not answer; to go back: scripts/update-live.sh --restore $saved" >&2
exit 1
