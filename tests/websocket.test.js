'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { WebSocketServer, WebSocket } = require('ws');

const { createServer } = require('../server');

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

function upstreamApp(req, res) {
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('upstream ok');
}

test('WebSocket connections pass through the proxy', async (t) => {
  const upstream = http.createServer(upstreamApp);
  const wss = new WebSocketServer({ server: upstream, path: '/game' });
  const seen = [];

  wss.on('connection', (socket, req) => {
    seen.push({
      url: req.url,
      host: req.headers.host,
      origin: req.headers.origin,
      cookie: req.headers.cookie,
      upgrade: req.headers.upgrade,
    });
    socket.on('message', (data, isBinary) => {
      socket.send(isBinary ? data : 'echo:' + data.toString());
    });
  });

  const upstreamPort = await listen(upstream);
  const proxy = createServer({ allowPrivate: true, log: false });
  const proxyPort = await listen(proxy);

  t.after(async () => {
    await close(proxy);
    await close(upstream);
    wss.close();
  });

  const url =
    'ws://127.0.0.1:' + proxyPort + '/p/ws/127.0.0.1:' + upstreamPort + '/game?room=7';
  const client = new WebSocket(url, { origin: 'http://127.0.0.1:' + proxyPort });

  const message = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no echo from the proxied socket')), 8000);
    client.once('open', () => client.send('ping'));
    client.once('message', (data) => {
      clearTimeout(timer);
      resolve(data.toString());
    });
    client.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });

  assert.equal(message, 'echo:ping');

  // Binary frames must pass too.
  const binary = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no binary echo')), 8000);
    client.once('message', (data, isBinary) => {
      clearTimeout(timer);
      resolve({ data: Buffer.from(data), isBinary });
    });
    client.send(Buffer.from([1, 2, 3, 4]));
  });
  assert.equal(binary.isBinary, true);
  assert.deepEqual([...binary.data], [1, 2, 3, 4]);

  client.close();

  assert.equal(seen.length, 1, 'upstream saw one connection');
  assert.equal(seen[0].url, '/game?room=7', 'upstream path and query');
  assert.equal(seen[0].host, '127.0.0.1:' + upstreamPort, 'upstream host header');
  assert.equal(seen[0].origin, 'http://127.0.0.1:' + upstreamPort, 'origin points at the site');
  assert.equal(String(seen[0].upgrade).toLowerCase(), 'websocket');
});

test('a socket at a non-proxy path is refused', async (t) => {
  const proxy = createServer({ allowPrivate: true, log: false });
  const proxyPort = await listen(proxy);
  t.after(() => close(proxy));

  const client = new WebSocket('ws://127.0.0.1:' + proxyPort + '/socket');
  const outcome = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), 5000);
    client.once('open', () => {
      clearTimeout(timer);
      resolve('open');
    });
    client.once('error', () => {
      clearTimeout(timer);
      resolve('rejected');
    });
  });

  assert.equal(outcome, 'rejected');
});

test('the proxy refuses private upstreams unless it is allowed', async (t) => {
  const proxy = createServer({ allowPrivate: false, log: false });
  const proxyPort = await listen(proxy);
  t.after(() => close(proxy));

  const response = await fetch('http://127.0.0.1:' + proxyPort + '/p/http/127.0.0.1:9/');
  assert.equal(response.status, 403);
});
