// Stands in front of n8n and lets nobody through until n8n is ready.
//
// While it starts, n8n 2.49.9 answers 200 "n8n is starting up. Please wait" to
// any request, a webhook included. To the sender that is a delivered event, so
// booking-api would never send it again and the booking would be lost. Behind
// the gate it gets a closed connection instead, and retries.
//
// It works on connections, not on requests: one opened to a ready n8n cannot
// outlive it, so there is nothing to check again later.
import http from 'node:http';
import net from 'node:net';

const N8N = { host: 'n8n', port: 5678 };

const isReady = () => new Promise((resolve) => {
  const request = http.get({ ...N8N, path: '/healthz/readiness', agent: false, timeout: 2000 }, (response) => {
    response.resume();
    resolve(response.statusCode === 200);
  });
  request.on('timeout', () => request.destroy());
  request.on('error', () => resolve(false));
});

net.createServer(async (client) => {
  client.on('error', () => {}); // 'close' follows
  if (!(await isReady())) {
    client.destroy();
    return;
  }
  const n8n = net.connect(N8N);
  n8n.on('error', () => {});
  n8n.on('close', () => client.destroy());
  client.on('close', () => n8n.destroy());
  client.pipe(n8n).pipe(client);
}).listen(5678);
