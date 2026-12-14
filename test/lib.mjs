import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const STUB = 'http://127.0.0.1:8080';
const WEBHOOK = 'http://gate:5678/webhook/bookings';
const json = (body) => ({ method: 'POST', body: JSON.stringify(body) });

export const reset = () => fetch(`${STUB}/reset`, json({}));
export const control = (settings) => fetch(`${STUB}/control`, json(settings));
export const state = async () => (await fetch(`${STUB}/state`)).json();

// What an unsigned request gets: a status, or undefined for no answer at all.
export const knock = async () => {
  try {
    const response = await fetch(WEBHOOK, { method: 'POST' });
    await response.arrayBuffer();
    return response.status;
  } catch {
    return undefined;
  }
};
export const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

// n8n is ready a moment before it has registered the webhook, and answers 404
// until then. booking-api just tries again later; the tests wait.
export async function webhookReady() {
  for (let i = 0; i < 300; i++) {
    if (await knock() === 401) return;
    await pause(100);
  }
  throw new Error('the webhook was not registered in 30 seconds');
}

// An event from ../events with its own id, of a booking of its own; data replaces
// some of its fields.
export function makeEvent(file, data = {}, id = randomUUID()) {
  const event = JSON.parse(readFileSync(`/events/${file}.json`, 'utf8'));
  return { ...event, id, data: { ...event.data, booking_id: randomUUID(), ...data } };
}

export const sign = (timestamp, body, secret = process.env.WEBHOOK_SECRET) =>
  createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex');

// What booking-api sends. headers replaces some of it, for the bad requests.
export async function deliver(event, headers = {}) {
  const body = typeof event === 'string' ? event : JSON.stringify(event);
  const timestamp = Math.floor(Date.now() / 1000);
  const response = await fetch(WEBHOOK, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Webhook-Id': event.id ?? '',
      'X-Webhook-Timestamp': String(timestamp),
      'X-Webhook-Signature': sign(timestamp, body),
      ...headers,
    },
    body,
  });
  const text = await response.text();
  let answer = text;
  try { answer = JSON.parse(text); } catch { /* n8n's own error pages */ }
  return { status: response.status, answer };
}

// The sheet as objects keyed by its header row.
export function table({ rows }) {
  const [header = [], ...data] = rows;
  return data.map((row) => Object.fromEntries(header.map((name, i) => [name, row[i]])));
}
