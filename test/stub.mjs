// Stands in for Google Sheets, Telegram and the Claude API in the tests. It
// keeps what it was sent, and misbehaves on request.
//
//   :443   the services, told apart by the Host header
//   :8080  POST /control {..} sets how they behave, GET /state shows what they
//          got, POST /reset forgets it
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';

const fresh = () => ({
  mode: { ai: 'ok', sheets: 'ok', telegram: 'ok' },
  answer: { type: 'question', wishes: 'Без силен аромат', draft: 'Здравейте! Салонът ще провери и ще Ви отговори.' },
  rows: [],
  valueInputOptions: [],
  messages: [],
  aiRequests: [],
});
let state = fresh();
// Requests a service in the mode 'hang' has not answered. The next /control or
// /reset cuts them off.
let hanging = [];

const readBody = async (req) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
};
const send = (res, status, body) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
};

function sheets(req, res, url, body) {
  if (state.mode.sheets === 'hang') return hanging.push(res);
  if (state.mode.sheets !== 'ok') return send(res, 503, { error: { code: 503, message: 'stub: unavailable' } });
  const path = decodeURIComponent(url.pathname);
  const option = url.searchParams.get('valueInputOption') ?? body?.valueInputOption;
  if (option) state.valueInputOptions.push(option);

  if (path.endsWith(':append')) {
    state.rows.push(...body.values);
    return send(res, 200, {});
  }
  if (path.endsWith('/values:batchUpdate')) {
    for (const { range, values } of body.data) writeCells(range, values);
    return send(res, 200, {});
  }
  if (req.method === 'PUT') {
    writeCells(path.split('/values/')[1], body.values);
    return send(res, 200, {});
  }
  if (path.includes('/values/')) return send(res, 200, { values: state.rows });
  return send(res, 200, { sheets: [{ properties: { sheetId: 0, title: 'Записвания' } }] });
}

// Understands the ranges the n8n node writes: "Sheet!A2:I2", "Sheet!C2", "Sheet!1:1".
function writeCells(range, values) {
  const [, column, row] = range.split('!').at(-1).match(/^([A-Z]*)(\d+)/);
  const left = column ? column.charCodeAt(0) - 65 : 0;
  values.forEach((cells, i) => {
    const target = (state.rows[Number(row) - 1 + i] ??= []);
    cells.forEach((cell, j) => { target[left + j] = cell; });
  });
}

// Refuses what Telegram's HTML mode refuses: unknown tags and bare < or &.
function telegram(req, res, url, body) {
  if (state.mode.telegram === 'hang') return hanging.push(res);
  if (state.mode.telegram !== 'ok') return send(res, 502, { ok: false, description: 'stub: bad gateway' });
  const bare = body.text.replace(/<\/?(b|i|u|s|code|pre|blockquote)>/g, '').replace(/&(amp|lt|gt|quot);/g, '');
  if (body.parse_mode !== 'HTML' || /[<>&]/.test(bare)) {
    return send(res, 400, { ok: false, error_code: 400, description: "Bad Request: can't parse entities" });
  }
  state.messages.push(body);
  return send(res, 200, { ok: true, result: { message_id: state.messages.length } });
}

function claude(req, res, url, body) {
  state.aiRequests.push({ body, version: req.headers['anthropic-version'], hasKey: Boolean(req.headers['x-api-key']) });
  const answer = (text, stop_reason = 'end_turn') => send(res, 200, {
    type: 'message', role: 'assistant', stop_reason,
    content: [{ type: 'thinking', thinking: '', signature: 'stub' }, { type: 'text', text }],
  });
  switch (state.mode.ai) {
    case 'ok': return answer(JSON.stringify(state.answer));
    case 'error': return send(res, 529, { type: 'error', error: { type: 'overloaded_error', message: 'stub' } });
    case 'hang': return undefined;
    case 'not json': return answer('Разбира се! Ето отговора:');
    case 'cut off': return answer(JSON.stringify(state.answer).slice(0, 40), 'max_tokens');
    case 'refusal': return send(res, 200, { type: 'message', role: 'assistant', stop_reason: 'refusal', content: [] });
    default: throw new Error(`unknown mode ${state.mode.ai}`);
  }
}

const services = {
  'oauth2.googleapis.com': (req, res) => send(res, 200, { access_token: 'stub', token_type: 'Bearer', expires_in: 3600 }),
  'sheets.googleapis.com': sheets,
  'api.telegram.org': telegram,
  'api.anthropic.com': claude,
};
const tls = { key: readFileSync('/tmp-test/key.pem'), cert: readFileSync('/tmp-test/cert.pem') };
https.createServer(tls, async (req, res) => {
  const raw = await readBody(req);
  const isJson = raw.length > 0 && req.headers['content-type']?.includes('json');
  services[req.headers.host](req, res, new URL(req.url, 'https://stub'), isJson ? JSON.parse(raw) : undefined);
}).listen(443);

http.createServer(async (req, res) => {
  const raw = await readBody(req);
  if (req.url === '/state') return send(res, 200, { ...state, hanging: hanging.length });
  for (const held of hanging.splice(0)) held.destroy();
  if (req.url === '/reset') state = fresh();
  if (req.url === '/control') {
    const { answer, rows, ...mode } = JSON.parse(raw);
    Object.assign(state.mode, mode);
    if (answer) state.answer = answer;
    if (rows) state.rows = rows;
  }
  return send(res, 200, {});
}).listen(8080);
