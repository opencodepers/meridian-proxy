'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { WebSocketServer } = require('ws');
const { createServer } = require('../../server');
const { listen, close } = require('../pipe-helper');
const { delay, createBlockedWebSocket } = require('./util');
const { loadClientInSandbox } = require('./client-util');
test('query flag forces pipe and polling fallback carries a socket without streaming GET', async (t) => {
  const upstream = http.createServer((req, res) => {
    res.writeHead(404);
    res.end();
  });
  const wss = new WebSocketServer({ server: upstream, path: '/echo', maxPayload: 64 * 1024 * 1024 });
  wss.on('connection', (socket) => {
    socket.on('message', (data, isBinary) => socket.send(data, { binary: isBinary }));
  });
  const upstreamPort = await listen(upstream);
  const proxy = createServer({ allowPrivate: true, log: false, pipe: { heartbeatMs: 200, pollWaitMs: 200 } });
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

  // Force pipe with the page query flag: native is never constructed.
  const forcedCalls = [];
  const forced = loadClientInSandbox(pageUrl, createBlockedWebSocket(forcedCalls), { search: '?__px_pipe=1' });
  assert.equal(forced.sandbox.__PX_GET_TRANSPORT__(), 'pipe');
  const wsForced = new forced.sandbox.WebSocket('ws://127.0.0.1:' + upstreamPort + '/echo');
  wsForced.binaryType = 'arraybuffer';
  const forcedReply = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('forced pipe socket timed out')), 10000);
    wsForced.onopen = () => wsForced.send('forced');
    wsForced.onmessage = (event) => {
      clearTimeout(timer);
      wsForced.close();
      resolve(String(event.data));
    };
    wsForced.onerror = () => reject(new Error('forced pipe socket error'));
  });
  assert.equal(await forcedReply, 'forced');
  assert.equal(forcedCalls.length, 0, 'query flag skipped the native WebSocket attempt');

  // Poll-only setting: stream GET is never requested and polling returns echoes.
  const pollCalls = [];
  const pollFetchLog = [];
  const pollStorage = {};
  const polled = loadClientInSandbox(pageUrl, createBlockedWebSocket(pollCalls), {
    search: '',
    storage: pollStorage,
    fetchLog: pollFetchLog,
  });
  polled.sandbox.__PX_TRANSPORT__ = 'poll';
  const wsPoll = new polled.sandbox.WebSocket('ws://127.0.0.1:' + upstreamPort + '/echo');
  wsPoll.binaryType = 'arraybuffer';
  const pollReply = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('poll pipe socket timed out')), 10000);
    wsPoll.onopen = () => wsPoll.send(new Uint8Array([4, 5, 6]).buffer);
    wsPoll.onmessage = (event) => {
      clearTimeout(timer);
      wsPoll.close();
      resolve(Array.from(new Uint8Array(event.data)));
    };
    wsPoll.onerror = () => reject(new Error('poll pipe socket error'));
  });
  assert.deepEqual(await pollReply, [4, 5, 6]);
  assert.equal(pollCalls.length, 0, 'poll mode skipped the native WebSocket attempt');
  assert.ok( pollFetchLog.some((url) => url.includes('op=poll')), 'polling GET was used');
  assert.ok(!pollFetchLog.some((url) => url.includes('op=stream')), 'streaming GET was not used');
  await delay(150);
});

