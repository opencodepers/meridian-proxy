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

