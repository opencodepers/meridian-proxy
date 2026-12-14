'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { WebSocketServer, WebSocket } = require('ws');

const { createServer } = require('../server');

// A Minecraft-style client sends big frames. Keep the test client and the test
// server well above the default so a real frame is not cut in half.
const BIG_FRAME = 2 * 1024 * 1024;
const SOCKET_LIMITS = { maxPayload: 64 * 1024 * 1024 };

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

function openSocket(url, options = {}) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { ...SOCKET_LIMITS, ...options });
    const timer = setTimeout(() => {
      reject(new Error('the socket did not open in time'));
    }, 15000);
    socket.once('open', () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function nextMessage(socket, timeout = 20000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no message arrived')), timeout);
    socket.once('message', (data, isBinary) => {
      clearTimeout(timer);
      resolve({ data, isBinary });
    });
  });
}

test('WebSocket connections pass through the proxy', async (t) => {
  const upstream = http.createServer(upstreamApp);
  const wss = new WebSocketServer({ server: upstream, path: '/game', ...SOCKET_LIMITS });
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

  const url = 'ws://127.0.0.1:' + proxyPort + '/p/ws/127.0.0.1:' + upstreamPort + '/game?room=7';
  const client = await openSocket(url, { origin: 'http://127.0.0.1:' + proxyPort });

  const text = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no echo from the proxied socket')), 8000);
    client.once('message', (data) => {
      clearTimeout(timer);
      resolve(data.toString());
    });
    client.send('ping');
  });
  assert.equal(text, 'echo:ping');

  // Binary frames must pass too.
  const binaryPromise = nextMessage(client, 8000);
  client.send(Buffer.from([1, 2, 3, 4]));
  const binary = await binaryPromise;
  assert.equal(binary.isBinary, true);
  assert.deepEqual([...Buffer.from(binary.data)], [1, 2, 3, 4]);

  client.close();

  assert.equal(seen.length, 1, 'upstream saw one connection');
  assert.equal(seen[0].url, '/game?room=7', 'upstream path and query');
  assert.equal(seen[0].host, '127.0.0.1:' + upstreamPort, 'upstream host header');
  assert.equal(seen[0].origin, 'http://127.0.0.1:' + upstreamPort, 'origin points at the site');
  assert.equal(String(seen[0].upgrade).toLowerCase(), 'websocket');
});

test('a socket goes to any host and any port the page names', async (t) => {
  // Two servers on two random (non-443) ports. The socket is sent to the second
  // one, which is not the host the page came from.
  const first = http.createServer(upstreamApp);
  const firstPort = await listen(first);

  const second = http.createServer(upstreamApp);
  const secondWss = new WebSocketServer({ server: second, path: '/relay', ...SOCKET_LIMITS });
  secondWss.on('connection', (socket, req) => {
    socket.on('message', () => socket.send('port:' + req.headers.host));
  });
  const secondPort = await listen(second);

  const proxy = createServer({ allowPrivate: true, log: false });
  const proxyPort = await listen(proxy);

  t.after(async () => {
    await close(proxy);
    await close(first);
    await close(second);
    secondWss.close();
  });

  const url = 'ws://127.0.0.1:' + proxyPort + '/p/ws/127.0.0.1:' + secondPort + '/relay';
  const client = await openSocket(url);
  t.after(() => client.terminate());
  const reply = nextMessage(client, 8000);
  client.send('who');
  const message = await reply;
  assert.equal(message.data.toString(), 'port:127.0.0.1:' + secondPort, 'the named port was used');
  client.close();

  assert.notEqual(firstPort, secondPort, 'the two servers are on different ports');
});

test('a large binary frame arrives byte for byte', async (t) => {
  const upstream = http.createServer(upstreamApp);
  const wss = new WebSocketServer({ server: upstream, path: '/big', ...SOCKET_LIMITS });
  wss.on('connection', (socket) => {
    socket.on('message', (data, isBinary) => {
      if (isBinary) socket.send(data, { binary: true });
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

  const client = await openSocket(
    'ws://127.0.0.1:' + proxyPort + '/p/ws/127.0.0.1:' + upstreamPort + '/big'
  );

  const payload = crypto.randomBytes(BIG_FRAME);
  const reply = nextMessage(client, 60000);
  client.send(payload, { binary: true });
  const message = await reply;
  client.close();

  assert.equal(message.isBinary, true, 'a binary frame stays binary');
  const back = Buffer.from(message.data);
  assert.equal(back.length, payload.length, 'the frame keeps its length');
  assert.ok(back.equals(payload), 'the frame arrives unchanged');
});

test('a real public socket is relayed through the proxy', async (t) => {
  const proxy = createServer({ allowPrivate: true, log: false });
  const proxyPort = await listen(proxy);
  t.after(() => close(proxy));

  // The outer hop is plain ws to the local proxy. The inner scheme is wss, so
  // the proxy connects to the public server over TLS on port 443.
  let client;
  try {
    client = await openSocket('ws://127.0.0.1:' + proxyPort + '/p/wss/ws.postman-echo.com/raw');
  } catch (error) {
    const code = error && error.code ? String(error.code) : '';
    if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET/.test(code) || /did not open/.test(String(error.message))) {
      t.skip('no network path to the public echo server');
      return;
    }
    throw error;
  }

  const reply = nextMessage(client, 25000);
  client.send('relay-check');
  const message = await reply;
  client.close();

  assert.equal(message.data.toString(), 'relay-check', 'the public server echoed the frame');
});

test('the relay check reports a reachable and an unreachable address', async (t) => {
  const upstream = http.createServer(upstreamApp);
  const upstreamPort = await listen(upstream);

  const proxy = createServer({ allowPrivate: true, log: false });
  const proxyPort = await listen(proxy);
  const blocked = createServer({ allowPrivate: false, log: false });
  const blockedPort = await listen(blocked);

  t.after(async () => {
    await close(proxy);
    await close(blocked);
    await close(upstream);
  });

  const good = await fetch(
    'http://127.0.0.1:' + proxyPort + '/__p/probe?target=' + encodeURIComponent('ws://127.0.0.1:' + upstreamPort)
  );
  assert.equal(good.status, 200);
  assert.equal((await good.json()).ok, true);

  const bad = await fetch(
    'http://127.0.0.1:' + proxyPort + '/__p/probe?target=' + encodeURIComponent('wss://127.0.0.1:9')
  );
  const badBody = await bad.json();
  assert.equal(badBody.ok, false);
  assert.match(badBody.detail, /refused|closed|answer/i);

  const privateAddress = await fetch(
    'http://127.0.0.1:' + blockedPort + '/__p/probe?target=' + encodeURIComponent('wss://127.0.0.1:' + upstreamPort)
  );
  assert.equal(privateAddress.status, 502);
  assert.match((await privateAddress.json()).detail, /local or private/i);

  const nonsense = await fetch('http://127.0.0.1:' + proxyPort + '/__p/probe?target=' + encodeURIComponent('http://x'));
  assert.equal(nonsense.status, 400);
});

test('a socket at a non-proxy path is refused', async (t) => {
  const proxy = createServer({ allowPrivate: true, log: false });
  const proxyPort = await listen(proxy);
  t.after(() => close(proxy));

  const outcome = await new Promise((resolve) => {
    const client = new WebSocket('ws://127.0.0.1:' + proxyPort + '/socket');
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
