#!/usr/bin/env bash
# Proves that a copy made by backup.sh can be restored: unpacks it into throwaway
# containers without a network and looks inside. Running services are not touched.
#
#   scripts/restore-check.sh [copy]     default: the latest in ~/backups/lead-flow
#
# Needs N8N_ENCRYPTION_KEY, from the environment or .env, and jq.
set -euo pipefail
cd "$(dirname "$0")/.."

copy=${1:-$(find "$HOME/backups/lead-flow" -mindepth 1 -maxdepth 1 -type d -name '20??????-??????' | sort | tail -1)}
[ -d "$copy" ] || { echo "no copy found" >&2; exit 1; }
echo "checking $copy"
N8N_ENCRYPTION_KEY=${N8N_ENCRYPTION_KEY:-$(sed -n 's/^N8N_ENCRYPTION_KEY=//p' .env)}
export N8N_ENCRYPTION_KEY

volume=lead-flow-restore-check
db=lead-flow-restore-check-db
cleanup() {
  docker rm -f "$db" >/dev/null 2>&1 || true
  docker volume rm "$volume" >/dev/null 2>&1 || true
}
trap cleanup EXIT
fail() { echo "FAILED: $1" >&2; exit 1; }
in_n8n() { docker run --rm -i --network none -e N8N_ENCRYPTION_KEY -v "$volume:/home/node/.n8n" "$@"; }

docker volume create "$volume" >/dev/null
in_n8n --entrypoint tar n8nio/n8n:2.49.9 -C /home/node/.n8n -xzf - <"$copy/n8n.tgz"

in_n8n --entrypoint node n8nio/n8n:2.49.9 -e '
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync("/home/node/.n8n/database.sqlite");
  const [row] = db.prepare("PRAGMA integrity_check").all();
  process.exit(row.integrity_check === "ok" ? 0 : 1);
' 2>/dev/null || fail "n8n's database is damaged"
echo "n8n's database is intact"

in_n8n n8nio/n8n:2.49.9 export:workflow --id=leadFlowBookings 2>/dev/null |
  jq -e 'if type == "array" then .[0] else . end | .nodes | length > 0' >/dev/null 2>&1 ||
  fail "n8n cannot start on the copy (wrong N8N_ENCRYPTION_KEY?) or the workflow is missing"
echo "the workflow is there"

# Decrypted only inside the pipe; nothing but names is printed.
in_n8n n8nio/n8n:2.49.9 export:credentials --all --decrypted 2>/dev/null |
  jq -er 'if length > 0 and all(.[]; .data | type == "object" and length > 0)
          then "credentials can be decrypted: " + (map(.name) | join(", ")) else empty end' ||
  fail "the credentials cannot be decrypted: wrong N8N_ENCRYPTION_KEY?"

docker run -d --name "$db" --network none --tmpfs /var/lib/postgresql/data \
  -e POSTGRES_USER=root -e POSTGRES_PASSWORD=check -e POSTGRES_DB=booking postgres:16-alpine >/dev/null
for _ in $(seq 60); do
  # Over TCP: the server that only runs the init scripts does not listen there.
  docker exec "$db" pg_isready -h 127.0.0.1 -U root -d booking >/dev/null 2>&1 && break
  sleep 1
done
docker exec -i "$db" pg_restore -U root -d booking --exit-on-error <"$copy/booking.dump" || fail "booking-api's database"
restored=$(docker exec "$db" psql -U root -d booking -Atc 'SELECT count(*) FROM bookings')
# Counted right after the dump was taken: a booking may have come in between.
echo "bookings restored: $restored, at the time of the copy: $(cat "$copy/bookings.count")"
[ "$restored" -gt 0 ] || [ "$(cat "$copy/bookings.count")" = 0 ] || fail "no bookings in the copy"
echo "the copy is good"
