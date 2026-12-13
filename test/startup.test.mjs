import assert from 'node:assert/strict';
import { test } from 'node:test';
import { knock, pause } from './lib.mjs';

// Runs while run.sh restarts n8n. A 2xx here would be an event lost: the sender
// would take it for delivered.
test('nothing is accepted while n8n restarts', { timeout: 120_000 }, async () => {
  const seen = new Set();
  const knockUntil = async (done) => {
    for (let status = await knock(); !done(status); status = await knock()) {
      seen.add(status);
      await pause(5);
    }
  };
  await knockUntil((status) => status === undefined);
  await knockUntil((status) => status === 401);
  assert.deepEqual([...seen].filter((status) => status < 400), []);
});
