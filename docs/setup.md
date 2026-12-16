# Setup and running

Requires Docker with Compose 2.24.4 or newer.

## 1. Start n8n

```bash
cp .env.example .env
openssl rand -hex 32   # N8N_ENCRYPTION_KEY in .env
openssl rand -hex 32   # WEBHOOK_SECRET in .env
docker compose up -d --wait
```

Open http://localhost:5678, create the owner account (it stays in your n8n), and
import the workflow:

```bash
docker compose exec n8n n8n import:workflow --input=/workflows/lead-flow.json
```

It appears in the list as *Lead flow: new bookings*. The next steps fill in what
the file deliberately leaves out: credentials, the spreadsheet and the chat.

## 2. Signature

Open the node *Compute signature*, create a credential of the type *Crypto* and
put `WEBHOOK_SECRET` from `.env` into *Hmac Secret*.

## 3. Telegram

1. Create a bot with [@BotFather](https://t.me/BotFather) and copy its token.
2. Write anything to the bot from the owner's account: a bot cannot write first.
3. Find the chat id: open `https://api.telegram.org/bot<token>/getUpdates` and
   take `message.chat.id`.
4. In the node *Notify owner in Telegram* create a *Telegram API* credential with
   the token, and replace `YOUR_CHAT_ID`.

## 4. Google Sheets

1. In the [Google Cloud console](https://console.cloud.google.com) create a
   project, enable the **Google Sheets API**, create a service account and a JSON
   key for it.
2. Create a spreadsheet, name its tab `Записвания` and leave it empty: the first
   booking writes the header row. Share it with the service account's email as an
   editor.
3. In the node *Write to Google Sheets* create a *Google Service Account API*
   credential with `client_email` and `private_key` from the JSON file, and
   replace `YOUR_SPREADSHEET_ID` with the part of the spreadsheet's URL between
   `/d/` and `/edit`.

The columns are `Дата и час`, `Клиент`, `Телефон`, `Услуга`, `Майстор`,
`Коментар`, `Тип`, `Статус`, `ID на събитието` (the last event applied) and
`ID на резервацията` (how the row is found). They can be moved and new ones added,
but their names have to stay.

**A sheet from before `ID на резервацията`:** add that header to the first row
before updating the workflow, and fill in the ids of the bookings that may still
change. Nothing fails without it: the workflow adds the column itself. But a row
without its booking's id is not found, so the first change of that booking makes
a second row and leaves the old one as it was. While booking-api still has the
event (7 days after delivery), this lists which id belongs to which row:

```bash
docker exec booking-api-postgres-1 psql -U root -d booking -c "SELECT id AS \"ID на събитието\", convert_from(payload, 'UTF8')::json->'data'->>'booking_id' AS \"ID на резервацията\" FROM outbox ORDER BY created_at"
```

## 5. AI

Create an API key in the [Claude Console](https://platform.claude.com), and an
*Anthropic* credential with it in the node *Ask Claude*. The model is set in
*Prepare AI request*.

To do without AI, deactivate the node *Ask Claude* (right click, *Deactivate*).
Messages then come without a draft.

## 6. Publish and test

Save and press **Publish**. Then send a test booking:

```bash
scripts/send-test-event.sh events/question.json
```

It prints `{"status":"processed"}`, and the row and the message appear. `events/`
also has an ordinary booking, one without a comment and one that tries to give
the model orders. Each run is a new booking; to see a repeat being recognised,
pass the event id that the previous run printed:

```bash
scripts/send-test-event.sh events/question.json <event id>
```

To change a booking, pass its id. `rescheduled`, `confirmed`, `cancelled` and
`reopened` continue the story of `booking.json`, in this order:

```bash
scripts/send-test-event.sh events/booking.json
BOOKING_ID=<booking id> scripts/send-test-event.sh events/rescheduled.json
```

## 7. Connect booking-api

In booking-api's `app.env`, with the same secret as above:

```env
WEBHOOK_URL=http://127.0.0.1:5678/webhook/bookings
WEBHOOK_SECRET=<WEBHOOK_SECRET from .env>
```

This works for booking-api started on the host (`make run`). If it runs in Docker
(`make up`), `127.0.0.1` is its own container. Then use
`WEBHOOK_URL=http://gate:5678/webhook/bookings`, uncomment `COMPOSE_FILE` in
`.env` here, and, with booking-api's stack up, join its network:

```bash
docker compose up -d
```

## 8. A booking-api on another machine

n8n listens only on this machine. To try it with a booking-api that runs elsewhere,
open a temporary public address (needs Node.js and
[cloudflared](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/)):

```bash
scripts/tunnel.mjs
```

It prints the `WEBHOOK_URL` for booking-api. Only `POST /webhook/bookings` gets
through; the editor stays closed. The address changes with every start, and Cloudflare
promises no uptime, so this is for a demo, not for a real salon.

## Changing the workflow

Do not import `workflows/lead-flow.json` again after the setup: that would wipe
the credentials, the chat and the spreadsheet chosen in the editor. Use

```bash
scripts/update-live.sh --dry-run   # what would change
scripts/update-live.sh             # change it; needs jq
```

It saves the running workflow to `backups/`, keeps what was set up by hand, and
publishes the result. `--restore <file>` puts a saved one back. The three nodes
that depend on the AI provider (*Prepare AI request*, *Ask Claude*, *Read AI
answer*) are left as they are in n8n, so another provider can be used there.

When booking-api gets new kinds of events too, update n8n first. A workflow that
does not know an event answers 422, and booking-api keeps sending it.

## Backups

```bash
scripts/backup.sh          # to ~/backups/lead-flow, the last 14 are kept
scripts/restore-check.sh   # unpacks the latest one aside and looks inside
```

A copy has n8n's data and booking-api's database (booking-api has to run in
Docker). It is on the same disk until you move it elsewhere, and it has clients'
personal data in it. Keep `N8N_ENCRYPTION_KEY` apart from the copies: without it
the credentials in them cannot be read, next to them it gives all of them away.

To restore for real, with the old `.env` in place:

```bash
docker compose down
docker run --rm -i -v lead-flow_n8n_data:/data --entrypoint sh n8nio/n8n:2.49.9 \
  -c 'find /data -mindepth 1 -delete && tar -C /data -xzf -' < <copy>/n8n.tgz
docker compose up -d
docker exec -i booking-api-postgres-1 pg_restore -U root -d booking --clean --if-exists < <copy>/booking.dump
```
