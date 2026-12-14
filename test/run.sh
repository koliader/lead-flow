#!/usr/bin/env bash
# Imports the workflow into an empty n8n and tests it against local stubs.
# Needs Docker, openssl and curl. Touches only the Compose project lead-flow-test.
set -euo pipefail
cd "$(dirname "$0")"

TEST_TMP=$(mktemp -d)
export TEST_TMP
export TEST_PORT=${TEST_PORT:-5679}
export N8N_ENCRYPTION_KEY=test-only-encryption-key
export WEBHOOK_SECRET=test-only-webhook-secret-0123456789

compose() { docker compose -f compose.yaml "$@"; }
node_() { docker run --rm --entrypoint node -v "$PWD:/test:ro" -v "$PWD/../workflows:/workflows:ro" n8nio/n8n:2.49.9 "$@"; }
cleanup() {
  compose down --timeout 5 >/dev/null 2>&1 || true
  docker volume rm lead-flow-test_n8n_data >/dev/null 2>&1 || true
  rm -r "$TEST_TMP"
}
trap cleanup EXIT

# One self-signed certificate for the names the stub answers to. Its key doubles
# as the key of a made-up Google service account.
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=lead-flow-stub \
  -addext "subjectAltName=DNS:oauth2.googleapis.com,DNS:sheets.googleapis.com,DNS:api.telegram.org,DNS:api.anthropic.com" \
  -keyout "$TEST_TMP/key.pem" -out "$TEST_TMP/cert.pem" 2>/dev/null
node_ /test/with-credentials.mjs /workflows/lead-flow.json >"$TEST_TMP/workflow.json"
# The ${...} below is JavaScript, not shell.
# shellcheck disable=SC2016
node_ -e '
  const [secret, privateKey] = process.argv.slice(1);
  const data = {
    crypto: { hmacSecret: secret },
    googleApi: { email: "stub@example.iam.gserviceaccount.com", privateKey, region: "global" },
    telegramApi: { accessToken: "1:stub", baseUrl: "https://api.telegram.org" },
    anthropicApi: { apiKey: "stub", url: "https://api.anthropic.com" },
  };
  console.log(JSON.stringify(Object.entries(data).map(([type, d]) => ({ id: `test-${type}`, name: `Test ${type}`, type, data: d }))));
' "$WEBHOOK_SECRET" "$(cat "$TEST_TMP/key.pem")" >"$TEST_TMP/credentials.json"
chmod -R a+rX "$TEST_TMP"

echo "== import into an empty n8n"
compose run --rm n8n import:workflow --input=/workflows/lead-flow.json
compose run --rm n8n import:credentials --input=/tmp-test/credentials.json
compose run --rm n8n import:workflow --input=/tmp-test/workflow.json
compose run --rm n8n publish:workflow --id=leadFlowBookings
compose up -d --wait

echo "== workflow"
compose exec -T stub node --test --test-reporter=spec /test/workflow.test.mjs

echo "== during a restart"
compose exec -T stub node --test --test-reporter=spec /test/startup.test.mjs &
startup=$!
sleep 2 # the test has to see n8n go down
compose restart n8n
wait "$startup"

echo "== after the restart"
compose exec -T stub node --test --test-reporter=spec /test/restart.test.mjs

echo "== scripts/send-test-event.sh"
for event in ../events/*.json; do
  WEBHOOK_URL="http://127.0.0.1:$TEST_PORT/webhook/bookings" ../scripts/send-test-event.sh "$event"
done
