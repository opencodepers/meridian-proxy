'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { WebSocketServer } = require('ws');
const { createServer } = require('../../server');
const { listen, close } = require('../pipe-helper');
const { delay, waitUntil, createBlockedWebSocket } = require('./util');
const { loadClientInSandbox } = require('./client-util');
test('client hook falls back from a blocked WebSocket to the HTTPS pipe and remembers the mode', async (t) => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(404);
    res.end();
  });
  const wss = new WebSocketServer({ server: upstream, path: '/echo', maxPayload: 64 * 1024 * 1024 });
  wss.on('connection', (socket) => {
    socket.on('message', (data, isBinary) => socket.send(data, { binary: isBinary }));
  });
  const upstreamPort = await listen(upstream);
  const proxy = createServer({ allowPrivate: true, log: false, pipe: { heartbeatMs: 300, endedTtlMs: 300 } });
  const proxyPort = await listen(proxy);

  t.after(async () => {
    proxy.closePipe();
    proxy.closeAllConnections();
    await close(proxy);
    wss.clients.forEach((client) => client.terminate());
    wss.close();
    await close(upstream);
  });

  const base = 'http://127.0.0.1:' + proxyPort;
  const pageUrl = base + '/p/http/127.0.0.1:' + upstreamPort + '/test-page';
  const nativeCalls = [];
  const { sandbox, storage, fetchLog } = loadClientInSandbox(pageUrl, createBlockedWebSocket(nativeCalls));
  assert.equal(sandbox.__PX_GET_TRANSPORT__(), 'socket');

  const events = [];
  const ws = new sandbox.WebSocket('ws://127.0.0.1:' + upstreamPort + '/echo');
  ws.binaryType = 'arraybuffer';
  ws.onerror = (event) => events.push('error:' + (event && event.message));
  ws.onclose = (event) => events.push('close:' + event.code);
  ws.onopen = () => {
    events.push('open');
    ws.send('hello');
  };
  ws.onmessage = (event) => {
    if (typeof event.data === 'string') {
      events.push('text:' + event.data);
      const big = new Uint8Array(200 * 1024);
      for (let i = 0; i < big.length; i += 1) big[i] = i & 255;
      ws.send(big.buffer);
      return;
    }
    const bytes = new Uint8Array(event.data);
    let ok = bytes.length === 200 * 1024;
    if (ok) {
      for (let i = 0; i < bytes.length; i += 1) {
        if (bytes[i] !== (i & 255)) {
          ok = false;
          break;
        }
      }
    }
    events.push('binary:' + bytes.length + ':' + ok);
    ws.close();
  };

  await waitUntil(() => events.includes('text:hello') && events.some((e) => e.startsWith('binary:')), 10000, 'pipe echo');
  await waitUntil(() => events.some((e) => e.startsWith('close:')), 5000, 'pipe close');

  assert.equal(nativeCalls.length, 1, 'the native constructor was tried once and failed');
  assert.ok(events.includes('open'), 'the page saw a normal open event');
  assert.ok(events.includes('text:hello'), 'text data came back through the pipe');
  assert.ok(events.includes('binary:204800:true'), '200 KB binary data came back byte for byte');
  assert.equal(storage.__px_ws_transport, 'pipe');
  assert.equal(sandbox.__PX_LAST_TRANSPORT__, 'pipe');
  assert.ok(fetchLog.some((url) => url.includes('op=open')), 'the pipe session opened');
  assert.ok(fetchLog.some((url) => url.includes('op=stream')), 'the streaming GET was used');
  assert.ok(fetchLog.some((url) => url.includes('op=send')), 'chunks went over POST');

  // The remembered mode skips the dead native attempt on the next visit.
  const ws2 = new sandbox.WebSocket('ws://127.0.0.1:' + upstreamPort + '/echo');
  ws2.binaryType = 'arraybuffer';
  const second = [];
  ws2.onopen = () => {
    second.push('open');
    ws2.send('second');
  };
  ws2.onmessage = (event) => {
    second.push(String(event.data));
    ws2.close();
  };
  await waitUntil(() => second.includes('second'), 10000, 'second pipe socket');
  assert.equal(nativeCalls.length, 1, 'second socket went straight to the pipe');
  await delay(150);
});

test('client hook snapshots binary frames before the caller reuses the buffer', async (t) => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(404);
    res.end();
  });
  const wss = new WebSocketServer({ server: upstream, path: '/echo', maxPayload: 64 * 1024 * 1024 });
  wss.on('connection', (socket) => {
    socket.on('message', (data, isBinary) => socket.send(data, { binary: isBinary }));
  });
  const upstreamPort = await listen(upstream);
  const proxy = createServer({ allowPrivate: true, log: false, pipe: { heartbeatMs: 300, endedTtlMs: 300 } });
  const proxyPort = await listen(proxy);

  t.after(async () => {
    proxy.closePipe();
    proxy.closeAllConnections();
    await close(proxy);
    wss.clients.forEach((client) => client.terminate());
    wss.close();
    await close(upstream);
  });

  const base = 'http://127.0.0.1:' + proxyPort;
  const pageUrl = base + '/p/http/127.0.0.1:' + upstreamPort + '/test-page';
  const nativeCalls = [];
  const { sandbox } = loadClientInSandbox(pageUrl, createBlockedWebSocket(nativeCalls), { search: '?__px_pipe=1' });
  const ws = new sandbox.WebSocket('ws://127.0.0.1:' + upstreamPort + '/echo');
  ws.binaryType = 'arraybuffer';
  const replies = [];
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('buffer snapshot echo timed out')), 10000);
    ws.onopen = () => {
      // Eaglercraft 1.20.6 sends a packet, then reuses the same buffer for the
      // next packet as soon as send() returns.
      const first = new Uint8Array([0x07, 4, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
      ws.send(first.buffer);
      first[0] = 0x08;
      first.fill(0xaa, 1);
      const second = new Uint8Array(8).fill(0x55);
      second[0] = 0x08;
      ws.send(second.buffer);
      second.fill(0);
    };
    ws.onmessage = (event) => {
      replies.push(Array.from(new Uint8Array(event.data)));
      if (replies.length === 2) {
        clearTimeout(timer);
        ws.close();
        resolve();
      }
    };
    ws.onerror = () => reject(new Error('buffer snapshot socket error'));
  });

  assert.deepEqual(replies[0], [0x07, 4, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 'first frame kept the bytes from send() time');
  assert.deepEqual(replies[1], [0x08, 0x55, 0x55, 0x55, 0x55, 0x55, 0x55, 0x55], 'second frame kept its own bytes');
  assert.equal(nativeCalls.length, 0, 'the forced pipe test never built a native socket');
});

test('socket listeners passed as objects with handleEvent get open, message and close events', async (t) => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(404);
    res.end();
  });
  const wss = new WebSocketServer({ server: upstream, path: '/echo' });
  wss.on('connection', (socket) => {
    socket.on('message', (data, isBinary) => socket.send(data, { binary: isBinary }));
  });
  const upstreamPort = await listen(upstream);
  const proxy = createServer({ allowPrivate: true, log: false, pipe: { heartbeatMs: 300, endedTtlMs: 300 } });
  const proxyPort = await listen(proxy);

  t.after(async () => {
    proxy.closePipe();
    proxy.closeAllConnections();
    await close(proxy);
    wss.clients.forEach((client) => client.terminate());
    wss.close();
    await close(upstream);
  });

  const base = 'http://127.0.0.1:' + proxyPort;
  const pageUrl = base + '/p/http/127.0.0.1:' + upstreamPort + '/test-page';
  const { sandbox } = loadClientInSandbox(pageUrl, createBlockedWebSocket([]), { search: '?__px_pipe=1' });
  const ws = new sandbox.WebSocket('ws://127.0.0.1:' + upstreamPort + '/echo');
  ws.binaryType = 'arraybuffer';
  const events = [];
  const removed = { handleEvent() { events.push('removed'); } };
  const openListener = { handleEvent() { events.push('open'); ws.send('hello'); } };
  const messageListener = {
    handleEvent(event) {
      events.push('text:' + String(event.data));
      ws.close();
    },
  };
  const closeListener = { handleEvent(event) { events.push('close:' + event.code); } };
  ws.addEventListener('open', removed);
  ws.removeEventListener('open', removed);
  ws.addEventListener('open', openListener);
  ws.addEventListener('message', messageListener);
  ws.addEventListener('close', closeListener);

  await waitUntil(() => events.includes('text:hello') && events.some((e) => e.startsWith('close:')), 10000, 'object listener echo');
  assert.ok(events.includes('open'), 'the handleEvent object got the open event');
  assert.ok(events.includes('text:hello'), 'the handleEvent object got the echoed message');
  assert.ok(!events.includes('removed'), 'removeEventListener removed the object listener');
});

