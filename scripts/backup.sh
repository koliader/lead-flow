#!/usr/bin/env bash
# Saves what cannot be made again: n8n's data (credentials, handled events,
# executions) and booking-api's database. Keeps the last 14 copies.
#
#   scripts/backup.sh [directory]     default: ~/backups/lead-flow
#
# n8n is stopped for a few seconds, because a copy of an SQLite file in use may be
# broken. booking-api keeps the events of that time and sends them afterwards.
#
# The copies hold clients' names and phone numbers. The credentials in them are
# encrypted with N8N_ENCRYPTION_KEY from .env, which is NOT copied: keep it
# somewhere else, because without it they cannot be read.
set -euo pipefail
umask 077
root=$(cd "$(dirname "$0")/.." && pwd)
target=${1:-$HOME/backups/lead-flow}
KEEP=14
DB=booking-api-postgres-1

mkdir -p "$target"
target=$(cd "$target" && pwd)
cd "$root"
name=$(date +%Y%m%d-%H%M%S)
partial=$target/.partial-$name
mkdir "$partial"

echo "booking-api's database"
docker exec "$DB" pg_dump -U root -Fc booking >"$partial/booking.dump"
docker exec "$DB" psql -U root -d booking -Atc 'SELECT count(*) FROM bookings' >"$partial/bookings.count"

echo "n8n's data"
trap 'docker compose start n8n >/dev/null 2>&1' EXIT # whatever happens below
docker compose stop n8n 2>/dev/null
docker run --rm --network none -v lead-flow_n8n_data:/data:ro --entrypoint tar n8nio/n8n:2.49.9 \
  -C /data -czf - . >"$partial/n8n.tgz"
trap - EXIT
docker compose start n8n 2>/dev/null

# Only a finished copy gets a real name.
mv "$partial" "$target/$name"
echo "saved to $target/$name ($(du -sh "$target/$name" | cut -f1))"

find "$target" -mindepth 1 -maxdepth 1 -type d -name '20??????-??????' | sort -r | tail -n +$((KEEP + 1)) |
  while read -r old; do
    rm -r "$old"
    echo "deleted the old copy $old"
  done
