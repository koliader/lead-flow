#!/usr/bin/env bash
# Sends an event to n8n the way booking-api does: signed, with a fresh timestamp.
#
#   scripts/send-test-event.sh [event.json] [event id]
#
# Every run gets a new event id and a new booking id, so the workflow handles it as
# a new booking. Pass the event id of an earlier run to see a repeat being
# recognised, and its booking id to change that booking:
#
#   BOOKING_ID=<id> scripts/send-test-event.sh events/cancelled.json
#
# WEBHOOK_SECRET comes from the environment or from .env. WEBHOOK_URL defaults to
# the local n8n.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)

file=${1:-$root/events/booking.json}
new_id() { cat /proc/sys/kernel/random/uuid 2>/dev/null || uuidgen | tr 'A-F' 'a-f'; }
id=${2:-$(new_id)}
booking=${BOOKING_ID:-$(new_id)}
url=${WEBHOOK_URL:-http://127.0.0.1:5678/webhook/bookings}
secret=${WEBHOOK_SECRET:-$(sed -n 's/^WEBHOOK_SECRET=//p' "$root/.env" 2>/dev/null || true)}
if [ -z "$secret" ]; then
  echo "WEBHOOK_SECRET is not set: put it into .env or the environment" >&2
  exit 1
fi

# The files carry the placeholders EVENT_ID and BOOKING_ID. $(...) drops the
# trailing newline, so the bytes signed are the bytes sent.
body=$(sed "s/EVENT_ID/$id/; s/BOOKING_ID/$booking/" "$file")
timestamp=$(date +%s)
signature=$(printf '%s.%s' "$timestamp" "$body" | openssl dgst -sha256 -hmac "$secret" | sed 's/^.* //')

echo "event $id, booking $booking ($(basename "$file"))"
curl --silent --show-error --max-time 60 --write-out '\nHTTP %{http_code}\n' \
  -H 'Content-Type: application/json' \
  -H "X-Webhook-Id: $id" \
  -H "X-Webhook-Timestamp: $timestamp" \
  -H "X-Webhook-Signature: $signature" \
  --data-raw "$body" "$url"
