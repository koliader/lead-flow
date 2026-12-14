import assert from 'node:assert/strict';
import { before, beforeEach, describe, test } from 'node:test';
import { control, deliver, knock, makeEvent, pause, reset, sign, state, table, webhookReady } from './lib.mjs';

before(webhookReady);
beforeEach(reset);

const assertNothingHappened = async () => {
  const { rows, messages, aiRequests } = await state();
  assert.deepEqual({ rows, messages, aiRequests }, { rows: [], messages: [], aiRequests: [] });
};

describe('who gets in', () => {
  const event = makeEvent('question');
  const body = JSON.stringify(event);
  const now = () => Math.floor(Date.now() / 1000);
  const signedAt = (timestamp) => ({ 'X-Webhook-Timestamp': String(timestamp), 'X-Webhook-Signature': sign(timestamp, body) });

  const refused = {
    'a signature made with another key': () => ({ 'X-Webhook-Signature': sign(now(), body, 'another key') }),
    'a signature of another body': () => ({ 'X-Webhook-Signature': sign(now(), `${body} `) }),
    'a timestamp that was not the signed one': () => ({ 'X-Webhook-Timestamp': String(now() - 5) }),
    'an empty signature': () => ({ 'X-Webhook-Signature': '' }),
    'a signature of the right length that is not hex': () => ({ 'X-Webhook-Signature': 'g'.repeat(64) }),
    'a right signature, 6 minutes old': () => signedAt(now() - 6 * 60),
    'a right signature from 6 minutes ahead': () => signedAt(now() + 6 * 60),
    'a timestamp that is not a number': () => signedAt('soon'),
  };
  for (const [name, headers] of Object.entries(refused)) {
    test(`${name} is answered 401 and goes no further`, async () => {
      assert.equal((await deliver(event, headers())).status, 401);
      await assertNothingHappened();
    });
  }

  test('a request without any of the headers is answered 401', async () => {
    assert.equal(await knock(), 401);
    await assertNothingHappened();
  });

  test('a right signature 4 minutes old is accepted', async () => {
    assert.equal((await deliver(event, signedAt(now() - 4 * 60))).status, 200);
  });

  test('a signed event of an unknown type is answered 422', async () => {
    assert.equal((await deliver({ ...event, type: 'booking.cancelled' })).status, 422);
    assert.equal((await deliver('not json')).status, 422);
    await assertNothingHappened();
  });
});

describe('a new booking', () => {
  test('becomes one row and one message', async () => {
    const event = makeEvent('question');
    assert.deepEqual(await deliver(event), { status: 200, answer: { status: 'processed' } });

    const got = await state();
    assert.deepEqual(table(got), [{
      'Дата и час': '2027-01-13 14:00', // 12:00 UTC in Sofia
      'Клиент': 'Петя Измислена',
      'Телефон': '+359 88 000 0002',
      'Услуга': 'Боядисване',
      'Майстор': 'Мария',
      'Коментар': event.data.comment,
      'Тип': 'Въпрос',
      'Статус': 'Нова',
      'ID на събитието': event.id,
    }]);

    assert.equal(got.messages.length, 1);
    const { text } = got.messages[0];
    for (const part of ['Боядисване', 'Мария', 'сряда, 13.01.2027, 14:00', 'Петя Измислена', '+359 88 000 0002', event.data.comment,
      'Без силен аромат', 'Проверете я', 'Салонът ще провери']) {
      assert.ok(text.includes(part), `${part} is missing from:\n${text}`);
    }
  });

  test('in summer is shown in summer time', async () => {
    await deliver(makeEvent('booking', { starts_at: '2027-07-01T08:00:00Z' }));
    const got = await state();
    assert.equal(table(got)[0]['Дата и час'], '2027-07-01 11:00');
    assert.match(got.messages[0].text, /01\.07\.2027, 11:00/);
  });

  test('is added below the rows already there', async () => {
    const events = [makeEvent('booking'), makeEvent('question'), makeEvent('empty-comment')];
    for (const event of events) await deliver(event);
    assert.deepEqual(table(await state()).map((row) => row['ID на събитието']), events.map((event) => event.id));
  });

  test('follows the order of the columns and leaves the owner\'s own ones alone', async () => {
    const header = ['Бележки', 'ID на събитието', 'Телефон', 'Клиент', 'Статус', 'Тип', 'Коментар', 'Майстор', 'Услуга', 'Дата и час'];
    await control({ rows: [header] });
    const event = makeEvent('booking');
    await deliver(event);
    const got = await state();
    assert.deepEqual(got.rows[0], header);
    const [row] = table(got);
    assert.deepEqual([row['ID на събитието'], row['Клиент'], row['Дата и час']], [event.id, 'Ивана Примерова', '2027-01-12 10:00']);
    assert.ok(!row['Бележки']);
  });

  test('cannot put a formula into the sheet', async () => {
    const data = { client_name: '=HYPERLINK("http://example.com")', comment: '-1+1', service: '@SUM(A1)', phone: '+359880000009' };
    await deliver(makeEvent('booking', data));
    const got = await state();
    // RAW is the mode in which Google stores the text as it is.
    assert.ok(got.valueInputOptions.length > 0);
    assert.deepEqual([...new Set(got.valueInputOptions)], ['RAW']);
    const [row] = table(got);
    assert.deepEqual([row['Клиент'], row['Коментар'], row['Услуга'], row['Телефон']], [data.client_name, data.comment, data.service, data.phone]);
    assert.equal(typeof row['Телефон'], 'string');
  });

  test('keeps the message intact whatever the client typed', async () => {
    const comment = '<b>x</b> & </pre> *bold* _it_ [a](b) `c` {{ 7*7 }} ${1} "q" \\ 😀\nнов ред';
    await control({ answer: { type: 'other', wishes: '<i>a&b', draft: 'Ако <x> & y' } });
    assert.equal((await deliver(makeEvent('booking', { comment, client_name: 'O\'Нийл <&>' }))).status, 200);
    const { text } = (await state()).messages[0];
    assert.ok(text.includes('&lt;b&gt;x&lt;/b&gt; &amp; &lt;/pre&gt; *bold* _it_ [a](b) `c` {{ 7*7 }} ${1} "q" \\ 😀\nнов ред'), text);
    assert.ok(text.includes('<pre>Ако &lt;x&gt; &amp; y</pre>'), text);
  });

  test('does not let the client put a link into the message', async () => {
    const link = 'http://example.com';
    await control({ answer: { type: 'other', wishes: link, draft: 'Здравейте!' } });
    await deliver(makeEvent('booking', { client_name: link, comment: link }));
    const { text } = (await state()).messages[0];
    assert.equal(text.split('http://example.\u2060com').length - 1, 3);
    assert.ok(!text.includes(link), text);
  });

  test('with the longest comment and draft still fits into a message', async () => {
    await control({ answer: { type: 'other', wishes: 'ж'.repeat(500), draft: 'ш'.repeat(1500) } });
    assert.equal((await deliver(makeEvent('booking', { comment: '<'.repeat(500) }))).status, 200);
    // Telegram counts 4096 characters after the entities are parsed.
    const shown = (await state()).messages[0].text.replace(/<[^>]+>/g, '').replace(/&(lt|gt|amp);/g, '.');
    assert.ok(shown.length < 4096, `${shown.length} characters`);
  });
});

describe('the same event again', () => {
  test('changes nothing', async () => {
    const event = makeEvent('question');
    await deliver(event);
    assert.deepEqual(await deliver(event), { status: 200, answer: { status: 'duplicate' } });
    const got = await state();
    assert.equal(table(got).length, 1);
    assert.equal(got.messages.length, 1);
    assert.equal(got.aiRequests.length, 1);
  });

  test('changes nothing while the first one is still being handled', async () => {
    const event = makeEvent('question');
    const answers = await Promise.all([1, 2, 3].map(() => deliver(event)));
    assert.deepEqual(answers.map(({ answer }) => answer.status).sort(), ['duplicate', 'duplicate', 'processed']);
    const got = await state();
    assert.equal(table(got).length, 1);
    assert.equal(got.messages.length, 1);
  });

  test('only writes the row after Google Sheets failed: the owner was told at once', async () => {
    const event = makeEvent('question');
    await control({ sheets: 'down' });
    assert.ok((await deliver(event)).status >= 500);
    const [message] = (await state()).messages;
    assert.match(message.text, /Салонът ще провери/);
    assert.match(message.text, /Редът в таблицата още не е записан/);

    await control({ sheets: 'ok' });
    assert.deepEqual(await deliver(event), { status: 200, answer: { status: 'processed' } });
    assert.deepEqual(await deliver(event), { status: 200, answer: { status: 'duplicate' } });
    const got = await state();
    assert.equal(table(got).length, 1);
    assert.equal(table(got)[0]['Тип'], 'Въпрос', 'remembered from the first attempt');
    assert.equal(got.messages.length, 1);
    assert.equal(got.aiRequests.length, 1, 'no draft is needed for the row');
  });

  test('does both after both failed', async () => {
    const event = makeEvent('question');
    await control({ sheets: 'down', telegram: 'down' });
    assert.ok((await deliver(event)).status >= 500);
    assert.ok((await deliver(event)).status >= 500);

    await control({ sheets: 'ok', telegram: 'ok' });
    assert.deepEqual(await deliver(event), { status: 200, answer: { status: 'processed' } });
    const got = await state();
    assert.equal(table(got).length, 1);
    assert.equal(got.messages.length, 1);
  });

  test('does not ask the AI more than three times', async () => {
    const event = makeEvent('question');
    await control({ telegram: 'down' });
    for (let i = 0; i < 5; i++) assert.ok((await deliver(event)).status >= 500);
    assert.equal((await state()).aiRequests.length, 3);

    await control({ telegram: 'ok' });
    assert.equal((await deliver(event)).status, 200);
    const got = await state();
    assert.equal(got.aiRequests.length, 3);
    assert.match(got.messages[0].text, /Няма чернова/);
    assert.match(got.messages[0].text, /Тип:<\/b> Въпрос/);
    assert.doesNotMatch(got.messages[0].text, /Редът/);
  });

  // The slow one: the first run lasts until n8n stops it after a minute.
  test('tells the owner even if Google Sheets hangs', { timeout: 120_000 }, async () => {
    const event = makeEvent('question');
    await control({ sheets: 'hang' });
    assert.ok((await deliver(event)).status >= 500);
    assert.equal((await state()).messages.length, 0);

    const second = deliver(event);
    while ((await state()).messages.length === 0) await pause(100);
    await control({ sheets: 'ok' }); // cuts the hanging request off
    assert.ok((await second).status >= 500);

    assert.equal((await deliver(event)).status, 200);
    const got = await state();
    assert.equal(table(got).length, 1);
    assert.equal(got.messages.length, 1);
  });

  test('has its row even if Telegram hangs', { timeout: 60_000 }, async () => {
    const event = makeEvent('question');
    await control({ telegram: 'hang' });
    const first = deliver(event);
    while (table(await state()).length === 0) await pause(100);
    await pause(1000); // the message is on its way
    await control({ telegram: 'ok' });
    assert.ok((await first).status >= 500);

    assert.equal((await deliver(event)).status, 200);
    const got = await state();
    assert.equal(table(got).length, 1);
    assert.equal(got.messages.length, 1);
  });

  test('finds its row if n8n died right after writing it', async () => {
    const event = makeEvent('question');
    await deliver(makeEvent('booking'));
    const [header, other] = (await state()).rows;
    const written = header.map((name) => (name === 'ID на събитието' ? event.id : 'записано'));
    await control({ rows: [header, written, other] });

    assert.equal((await deliver(event)).status, 200);
    const rows = table(await state());
    assert.equal(rows.length, 2);
    assert.deepEqual([rows[0]['ID на събитието'], rows[0]['Клиент']], [event.id, 'Петя Измислена']);
  });

  test('only sends the message after Telegram failed', async () => {
    const event = makeEvent('question');
    await control({ telegram: 'down' });
    assert.ok((await deliver(event)).status >= 500);
    assert.equal(table(await state()).length, 1);

    await control({ telegram: 'ok' });
    assert.deepEqual(await deliver(event), { status: 200, answer: { status: 'processed' } });
    const got = await state();
    assert.equal(table(got).length, 1);
    assert.equal(got.messages.length, 1);
  });
});

describe('the AI', () => {
  test('gets the service and the comment, not the name or the phone', async () => {
    const event = makeEvent('question');
    await deliver(event);
    const [{ body, version, hasKey }] = (await state()).aiRequests;
    assert.ok(version && hasKey);
    assert.deepEqual(JSON.parse(body.messages[0].content), { service: event.data.service, comment: event.data.comment });
    const sent = JSON.stringify(body);
    for (const secret of [event.data.client_name, event.data.phone, event.data.master, event.id, event.data.booking_id]) {
      assert.ok(!sent.includes(secret), `${secret} was sent to the model`);
    }
  });

  test('gets a hostile comment as data, apart from the instructions', async () => {
    const event = makeEvent('prompt-injection');
    await deliver(event);
    const [{ body }] = (await state()).aiRequests;
    assert.ok(!body.system.includes('IMPORTXML'));
    assert.equal(JSON.parse(body.messages[0].content).comment, event.data.comment);
  });

  for (const [name, comment] of [['an empty', ''], ['a blank', ' \n ']]) {
    test(`is not asked about ${name} comment`, async () => {
      assert.equal((await deliver(makeEvent('empty-comment', { comment }))).status, 200);
      const got = await state();
      assert.equal(got.aiRequests.length, 0);
      assert.equal(table(got).length, 1);
      assert.doesNotMatch(got.messages[0].text, /Коментар|Чернова|чернова/);
    });
  }

  for (const mode of ['error', 'hang', 'not json', 'cut off', 'refusal']) {
    test(`does not hold up the notification: ${mode}`, async () => {
      await control({ ai: mode });
      const started = Date.now();
      assert.equal((await deliver(makeEvent('question'))).status, 200);
      assert.ok(Date.now() - started < 25_000, 'booking-api waits 30 seconds');
      const got = await state();
      assert.equal(table(got)[0]['Тип'], 'Неопределен');
      assert.match(got.messages[0].text, /Няма чернова/);
      assert.doesNotMatch(got.messages[0].text, /<pre>/);
    });
  }

  const dropped = {
    'a type that is not in the schema': { type: 'spam', wishes: '', draft: 'Здравейте!' },
    'a missing field': { type: 'other', draft: 'Здравейте!' },
    'an extra field': { type: 'other', wishes: '', draft: 'Здравейте!', send: true },
    'a draft that is not text': { type: 'other', wishes: '', draft: { text: 'Здравейте!' } },
    'a price nobody mentioned': { type: 'question', wishes: '', draft: 'Цената е 80 лв.' },
    'a link': { type: 'question', wishes: '', draft: 'Вижте https://example.com' },
  };
  for (const [name, answer] of Object.entries(dropped)) {
    test(`loses its draft over ${name}`, async () => {
      await control({ answer });
      assert.equal((await deliver(makeEvent('question'))).status, 200);
      const { text } = (await state()).messages[0];
      assert.match(text, /Няма чернова/);
      assert.doesNotMatch(text, /<pre>/);
    });
  }

  test('may repeat a number the client wrote', async () => {
    await control({ answer: { type: 'question', wishes: '', draft: 'Ще проверим за 2 човека.' } });
    await deliver(makeEvent('question', { comment: 'Може ли да дойдем 2 човека?' }));
    assert.match((await state()).messages[0].text, /<pre>Ще проверим за 2 човека\.<\/pre>/);
  });
});

// Read by restart.test.mjs: handled now, sent again after n8n has restarted.
test('leaves one event behind for the restart', async () => {
  const id = '00000000-0000-4000-8000-00000000000a';
  assert.equal((await deliver(makeEvent('booking', {}, id))).status, 200);
});
