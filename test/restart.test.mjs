import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { deliver, makeEvent, reset, state, webhookReady } from './lib.mjs';

before(webhookReady);

test('an event handled before the restart is still known', async () => {
  await reset();
  const event = makeEvent('booking', {}, '00000000-0000-4000-8000-00000000000a');
  assert.deepEqual(await deliver(event), { status: 200, answer: { status: 'duplicate' } });
  const { rows, messages } = await state();
  assert.deepEqual({ rows, messages }, { rows: [], messages: [] });
});

test('a booking cancelled before the restart does not come back', async () => {
  await reset();
  const event = makeEvent('booking', { booking_id: '00000000-0000-4000-8000-00000000000b' });
  assert.deepEqual(await deliver(event), { status: 200, answer: { status: 'stale' } });
  const { rows, messages } = await state();
  assert.deepEqual({ rows, messages }, { rows: [], messages: [] });
});

test('a new event is handled after the restart', async () => {
  assert.deepEqual(await deliver(makeEvent('booking')), { status: 200, answer: { status: 'processed' } });
});
