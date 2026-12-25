# lead-flow

A client books a visit on a salon's site. A few seconds later the owner has the
booking as a row in a Google Sheet and as a Telegram message. If the client left
a comment, the message also has a draft reply written by AI, for the owner to
check. When the booking is moved, confirmed or cancelled, the same row changes
and the owner is told.

It is an [n8n](https://n8n.io) workflow that receives webhooks from
[booking-api](https://github.com/koliader/booking-api), the backend of the
[demo site](https://koliader.github.io/salon-demo/).

[![A frame from the demo video: Telegram is down, the row is already saved, and the retry sends only the message](docs/demo.jpg)](https://koliader.github.io/lead-flow-technical.mp4)

[Watch the demo video (1:12)](https://koliader.github.io/lead-flow-technical.mp4)

**The salon is fictional,** and so are all names and phone numbers here. This is a
portfolio project, not a product in use.

```mermaid
flowchart LR
    site[Salon site] --> api[booking-api]
    api -->|webhook| n8n[lead-flow in n8n]
    n8n --> sheet[Google Sheets]
    n8n --> tg[Telegram]
    n8n -.->|comment only| ai[Claude]
```

## What the owner gets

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

## What makes it more than a demo

Sending data from one service to another is easy. The work here is making sure
no booking is lost or announced twice when one of the services is down.

- **Nothing is lost.** booking-api keeps every event until n8n accepts it, and
  retries for about 3 days.
- **Nothing is done twice.** A repeated event is recognised and skipped. If
  Google is down but Telegram works, the retry only writes the row.
- **Changes in any order.** Every event carries the booking's version, so a late
  "moved" cannot undo a "cancelled".
- **Only booking-api gets in.** Every webhook is signed with a shared secret.
- **AI is kept on a leash.** It never sees the client's name or phone, its answer
  is checked, and a draft with a price or a link it made up is thrown away.
  Nothing is sent to the client.

## Try it

You need Docker. The short version:

```bash
cp .env.example .env    # fill in two random secrets, see docs/setup.md
docker compose up -d --wait
docker compose exec n8n n8n import:workflow --input=/workflows/lead-flow.json
```

Then connect Telegram, Google Sheets and the AI in the n8n editor at
http://localhost:5678, and send a test booking:

```bash
scripts/send-test-event.sh events/question.json
```

Step by step: [docs/setup.md](docs/setup.md).

Run the tests, which use local stand-ins for Google, Telegram and the AI:

```bash
test/run.sh
```

**Tested so far:** a booking made on the demo site reached real Telegram and
Google Sheets, and one booking was moved and cancelled on the live setup by hand.
The AI was run through OpenRouter, not the Claude API that this workflow file uses.

## More

- [docs/how-it-works.md](docs/how-it-works.md): the full flow, what each event
  does, what happens when a service fails, and the known limits.
- [docs/setup.md](docs/setup.md): setup, updating the running workflow, backups.

## License

[MIT](LICENSE)
