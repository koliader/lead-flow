# How it works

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

## What each event does

| Event | `Статус` in the row | Message to the owner |
|---|---|---|
| `booking.created` | `Нова` | Нов час, with the draft |
| `booking.confirmed` | `Потвърдена` | none: the owner did it |
| `booking.cancelled` | `Отменена` | Отменен час |
| `booking.rescheduled` | as it was; date and `Майстор` change | Преместен час, old time → new |
| `booking.reopened` | `Нова` | Възстановен час; none if it was only confirmed before |

A change does not touch `Тип`, which is about the comment on the new booking, nor
the columns you added. The other columns are written anew each time, so keep
notes in columns of your own. A booking that has no row gets one. The AI is not
asked about changes.

```text
Преместен час: Дамско подстригване
Майстор: Мария → Елена
Кога: вторник, 12.01.2027, 10:00 → сряда, 13.01.2027, 15:30
Клиент: Ивана Примерова
Телефон: +359 88 000 0001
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

## Why there is a gate

While it starts, n8n 2.49.9 answers `200 n8n is starting up. Please wait` to any
request, webhooks included. A sender takes that for success, and the booking is
lost. [gate/gate.mjs](../gate/gate.mjs), a few lines of Node.js in front of n8n,
closes connections until n8n reports that it is ready.

## Tests

```bash
test/run.sh
```

imports the workflow into an empty n8n and runs it against local stand-ins for
Google, Telegram and the Claude API: bad signatures, repeats, failures of each
service, changes in any order, a restart of n8n, hostile comments. The workflow is
the file from `workflows/`; only credentials are added. Inside the test network
the real host names lead to [test/stub.mjs](../test/stub.mjs), and there is no way
out of it.

The stand-ins follow the public documentation of these APIs, so they show how the
workflow behaves, not that Google, Telegram or Anthropic accept its requests, and
not how good the drafts are. That takes real keys: see
[step 6 of the setup](setup.md#6-publish-and-test).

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
