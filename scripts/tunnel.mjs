#!/usr/bin/env node
// Gives the local webhook a temporary public https address (a Cloudflare Quick
// Tunnel), for a booking-api that runs elsewhere. Needs cloudflared.
//
// Only POST /webhook/bookings gets through. The n8n editor, its API and every
// other path stay on this machine. The address changes with every start.
import http from 'node:http';
import { spawn } from 'node:child_process';

const PATH = '/webhook/bookings';
const MAX_BODY = 64 * 1024;

const server = http.createServer((req, res) => {
  const refuse = (status) => { res.writeHead(status, { Connection: 'close' }).end(); };
  if (req.method !== 'POST' || req.url !== PATH) return refuse(404);

  const chunks = [];
  let size = 0;
  req.on('error', () => {});
  req.on('data', (chunk) => {
    size += chunk.length;
    if (size <= MAX_BODY) chunks.push(chunk);
    else if (!res.headersSent) refuse(413);
  });
  req.on('end', () => {
    if (res.headersSent) return;
    const headers = { 'Content-Type': 'application/json', 'Content-Length': size };
    for (const name of ['x-webhook-id', 'x-webhook-timestamp', 'x-webhook-signature']) {
      if (req.headers[name]) headers[name] = req.headers[name];
    }
    const upstream = http.request(
      { host: '127.0.0.1', port: 5678, path: PATH, method: 'POST', headers, timeout: 90_000 },
      (answer) => {
        console.log(new Date().toISOString(), 'webhook', answer.statusCode);
        res.writeHead(answer.statusCode, { 'Content-Type': answer.headers['content-type'] ?? 'text/plain' });
        answer.pipe(res);
      },
    );
    upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
    // Not a 2xx, so booking-api sends the event again later.
    upstream.on('error', (error) => {
      console.error(new Date().toISOString(), 'n8n is not reachable:', error.message);
      if (res.headersSent) res.destroy();
      else refuse(502);
    });
    upstream.end(Buffer.concat(chunks));
  });
});

server.listen(0, '127.0.0.1', () => {
  const tunnel = spawn('cloudflared', ['tunnel', '--no-autoupdate', '--url', `http://127.0.0.1:${server.address().port}`],
    { stdio: ['ignore', 'ignore', 'pipe'] });
  let shown = false;
  tunnel.stderr.setEncoding('utf8').on('data', (text) => {
    const address = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/);
    if (address && !shown) {
      shown = true;
      console.log(`WEBHOOK_URL=${address[0]}${PATH}`);
    }
    for (const line of text.split('\n')) if (/ ERR /.test(line)) console.error(line);
  });
  tunnel.on('error', (error) => { console.error('cannot start cloudflared:', error.message); process.exit(1); });
  tunnel.on('exit', (code) => process.exit(code ?? 1));
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => tunnel.kill());
});
