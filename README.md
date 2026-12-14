# lead-flow

A client books a visit on a salon's site. A few seconds later the booking is a
row in the owner's Google Sheet, and the owner has a Telegram message with the
details and, if the client left a comment, a draft reply to check and send. When
the booking is moved, confirmed or cancelled, the same row changes.

It is an [n8n](https://n8n.io) workflow fed by signed webhooks from
[booking-api](https://github.com/koliader/booking-api). The problem it solves is
not moving data from one service to another, but doing so without losing a
booking or announcing it twice when one of those services is down.

**The salon is fictional.** So are all names and phone numbers here. This is a
portfolio project, not a product in use.

**Tried by hand with real Telegram and Google Sheets:** a booking made on the public
[demo site](https://koliader.github.io/salon-demo/) reached both. Moving and cancelling
a booking have only been tested against local stand-ins. The AI step was run through
OpenRouter, not the Claude API that this workflow file uses. See [Tests](#tests).

## How it works

```mermaid
flowchart TB
    site[POST /bookings] --> api[booking-api]
    api -->|one transaction| db[(booking + outbox event)]
    db --> dispatcher
    dispatcher -->|"signed webhook, retried until 2xx"| gate

    subgraph lead-flow
        gate[gate: n8n ready?] --> check{signature and<br/>timestamp valid?}
        check -->|no| refuse[401]
        check -->|yes| seen{event already<br/>handled?}
        seen -->|yes| ok[200]
        seen -->|no| late{older than what<br/>the row shows?}
        late -->|yes| ok
        late -->|"no, new booking<br/>with a comment"| ai[Claude: type,<br/>wishes, draft]
        late -->|no, anything else| left{what is<br/>still missing?}
        ai -->|answer or failure| left
        left --> row[Google Sheets row]
        left --> tg[Telegram message<br/>to the owner]
        row -->|written or failed| both{both done?}
        tg -->|sent or failed| both
        both -->|yes| ok
        both -->|no| retry[500: send it<br/>again later]
    end
```

- **Signature.** HMAC-SHA256 over `<timestamp>.<raw body>`, compared in constant
  time; a timestamp more than 5 minutes off is refused. booking-api signs every
  attempt anew, so its late retries still pass.
- **Once per event.** Ids of handled events are kept in an n8n data table, on the
  same volume as the rest of n8n's data. An event is `recorded` after its row is
  written and `notified` after the message is sent, and n8n answers 2xx only
  when it is both. A retry does only what is missing.
- **The row and the message do not wait for each other.** With Google down the
  owner still gets the message, which then says that the row will follow.
- **One booking, one row.** The row is found by the booking's id, so a change
  updates it. Every event has the whole booking and its `version`. Events may
  arrive in any order; one with a lower version than the row already shows is
  answered `{"status":"stale"}` and changes nothing. So a booking cancelled while
  n8n was down does not come back as new.
- **AI.** Claude gets the service and the comment, never the name or the phone.
  The comment is passed as data, apart from the instructions. The answer has to
  match a JSON schema, which is checked again in the workflow, and a draft with a
  link or a number the client did not write is thrown away: the model knows
  neither prices nor free times.
- **Nothing is sent to the client.** The draft goes to the owner, marked as one
  to check.
- **Cells are text.** Rows are written in the `RAW` mode of the Sheets API, so
  `=IMPORTXML(...)` in a comment stays a comment and `+359...` keeps its plus.

The message, with an answer made up for the tests:

```text
Нов час: Боядисване
Майстор: Мария
Кога: сряда, 13.01.2027, 14:00
Клиент: Петя Измислена
Телефон: +359 88 000 0002
Коментар: Здравейте! Колко струва боядисването за дълга коса и имате ли свободен час в събота?
Тип: Въпрос
Пожелания: Без силен аромат

Чернова от AI. Проверете я, преди да я изпратите:
Здравейте! Салонът ще провери и ще Ви отговори.
```

### What each event does

| Event | `Статус` in the row | Message to the owner |
|---|---|---|
| `booking.created` | `Нова` | Нов час, with the draft |
| `booking.confirmed` | `Потвърдена` | none: the owner did it |
| `booking.cancelled` | `Отменена` | Отменен час |
| `booking.rescheduled` | as it was; date and `Майстор` change | Преместен час, old time → new |
| `booking.reopened` | `Нова` | Възстановен час; none if it was only confirmed before |

A change does not touch `Тип`, which is about the comment on the new booking, nor
the columns you added. The other columns listed below are written anew each time,
so keep notes in columns of your own. A booking that has no row gets one. The AI
is not asked about changes.

```text
Преместен час: Дамско подстригване
Майстор: Мария → Елена
Кога: вторник, 12.01.2027, 10:00 → сряда, 13.01.2027, 15:30
Клиент: Ивана Примерова
Телефон: +359 88 000 0001
```

## Setup

Requires Docker with Compose 2.24.4 or newer.

### 1. Start n8n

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

### 2. Signature

Open the node *Compute signature*, create a credential of the type *Crypto* and
put `WEBHOOK_SECRET` from `.env` into *Hmac Secret*.

### 3. Telegram

1. Create a bot with [@BotFather](https://t.me/BotFather) and copy its token.
2. Write anything to the bot from the owner's account: a bot cannot write first.
3. Find the chat id: open `https://api.telegram.org/bot<token>/getUpdates` and
   take `message.chat.id`.
4. In the node *Notify owner in Telegram* create a *Telegram API* credential with
   the token, and replace `YOUR_CHAT_ID`.

### 4. Google Sheets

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

### 5. AI

Create an API key in the [Claude Console](https://platform.claude.com), and an
*Anthropic* credential with it in the node *Ask Claude*. The model is set in
*Prepare AI request*.

To do without AI, deactivate the node *Ask Claude* (right click, *Deactivate*).
Messages then come without a draft.

### 6. Publish and test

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

### 7. Connect booking-api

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

### 8. A booking-api on another machine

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

## When something fails

| What | What happens |
|---|---|
| n8n is down or starting | The event waits in booking-api's outbox and is retried with growing pauses for about 3 days |
| Google Sheets fails, or its tab or a column was renamed | The message goes out with a note that the row is still missing. n8n answers 5xx, and retries write only the row. If it was written after all, it is found by its booking id and updated |
| Telegram fails | The row is written, n8n answers 5xx, and retries only send the message |
| Events of one booking arrive in the wrong order | The newest version stays in the row; an older event that comes later is answered 200 `stale`. If the row could not be written yet, an older event may still write it, but is not announced, and the retry of the newer one puts it right |
| Claude fails, is slower than 10 seconds, declines or answers off the schema | The row and the message go out without a draft, and the message says so. The model is asked at most 3 times per event, however many retries there are |
| n8n is slower than the 30 seconds booking-api waits | booking-api sends the event again; that waits for the first run and then finds the event handled |
| A service hangs | The run is stopped after a minute, and the next one starts. A run that was cut off had tried the row first, so its retry starts with the message |
| All retries are used up | The event stays in booking-api's `outbox` table as `failed`. `GET /webhook/status` there shows the count, `POST /webhook/retry` sends them again |

### Why there is a gate

While it starts, n8n 2.49.9 answers `200 n8n is starting up. Please wait` to any
request, webhooks included. A sender takes that for success, and the booking is
lost. [gate/gate.mjs](gate/gate.mjs), a few lines of Node.js in front of n8n,
closes connections until n8n reports that it is ready.

## Tests

```bash
test/run.sh
```

imports the workflow into an empty n8n and runs it against local stand-ins for
Google, Telegram and the Claude API: bad signatures, repeats, failures of each
service, changes in any order, a restart of n8n, hostile comments. The workflow is
the file from `workflows/`; only credentials are added. Inside the test network
the real host names lead to [test/stub.mjs](test/stub.mjs), and there is no way
out of it.

The stand-ins follow the public documentation of these APIs, so they show how the
workflow behaves, not that Google, Telegram or Anthropic accept its requests, and
not how good the drafts are. That takes real keys: see step 6 above.

## Limits

- **Two messages are possible.** If n8n dies after Telegram has taken the message
  and before that is written down, the retry sends it again. Telegram has no way
  to ask for a message only once.
- **One booking at a time.** Runs are limited to one, which is what makes repeats
  safe. A salon will not notice; a busy site would need a different design.
- **The comment goes to Anthropic as it is.** If the client writes a name or a
  phone number into it, the model sees them. Turn the AI off if that is a problem.
- **The instructions to the model lower the risk of prompt injection, they do not
  remove it.** What limits the damage is that the model has no tools, knows
  nothing about other clients, and its text reaches only the owner.
- **Personal data** stays in n8n's executions for a week and in the spreadsheet
  until you delete it. The two data tables have only ids, versions, the type of
  the comment and what was done, and are never cleaned.
- **A booking that was changed before its first event arrived** is announced as
  what it is now. If the owner had confirmed it by then, there is no message and
  no draft, only the row.
- **The client is not told** that a visit was moved or cancelled; the owner calls.
- n8n listens on 127.0.0.1. To receive webhooks from another machine for good it needs
  a reverse proxy with HTTPS; `scripts/tunnel.mjs` is enough for a demo.

## License

[MIT](LICENSE)
