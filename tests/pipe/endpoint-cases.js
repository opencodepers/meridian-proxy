'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('node:net');
const { createServer } = require('../../server');
const { listen, close, openPipeChannel } = require('../pipe-helper');
const { delay, waitUntil, collectChannel } = require('./util');
test('pipe endpoint carries ordered bytes both ways, heartbeats, polls, closes upstream and keeps the allow-list', async (t) => {
  const sockets = new Set();
  const upstream = net.createServer((socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('data', (chunk) => socket.write(chunk));
  });
  const upstreamPort = await listen(upstream);
  const proxy = createServer({
    allowPrivate: true,
    log: false,
    pipe: { heartbeatMs: 150, pollWaitMs: 150, sessionIdleMs: 5000, endedTtlMs: 500, maxDownstreamQueue: 32 * 1024 },
  });
  const proxyPort = await listen(proxy);
  const blocked = createServer({ allowPrivate: false, log: false });
  const blockedPort = await listen(blocked);

  t.after(async () => {
    proxy.closePipe();
    blocked.closePipe();
    await close(proxy);
    await close(blocked);
    await close(upstream);
  });

  const base = 'http://127.0.0.1:' + proxyPort;
  const target = { host: '127.0.0.1', port: upstreamPort, secure: false, path: '/echo' };

  // Ordered bytes, both directions, including a 1 MB burst.
  const streamChannel = await openPipeChannel(base, target);
  const streamData = collectChannel(streamChannel);
  await streamChannel.send(Buffer.from('hello '));
  await streamChannel.send(Buffer.from('world'));
  await streamData.waitLength(11);
  assert.equal(streamData.bytes().toString('utf8'), 'hello world');

  const burst = Buffer.alloc(1024 * 1024);
  for (let i = 0; i < burst.length; i += 1) burst[i] = (i * 31 + 7) & 255;
  const burstStarted = Date.now();
  for (let offset = 0; offset < burst.length; offset += 32 * 1024) {
    await streamChannel.send(burst.subarray(offset, offset + 32 * 1024));
  }
  const received = await streamData.waitLength(11 + burst.length, 30000);
  const burstElapsed = (Date.now() - burstStarted) / 1000;
  assert.ok(received.subarray(11).equals(burst), 'the 1 MB burst arrived byte for byte in order');
  assert.equal(streamData.length(), 11 + burst.length, 'no extra bytes were added');
  const mbPerSecond = 1 / burstElapsed;
  t.diagnostic(`pipe loopback burst: 1 MB each way in ${burstElapsed.toFixed(2)}s = ${mbPerSecond.toFixed(2)} MB/s`);
  console.log(`PIPE_SPEED loopback ${mbPerSecond.toFixed(2)} MB/s (1 MB each way, ${burstElapsed.toFixed(2)}s)`);

  // Heartbeat keeps an idle streaming GET alive.
  await waitUntil(() => streamData.heartbeats.length > 0, 3000, 'pipe heartbeat');
  assert.ok(streamData.heartbeats.length > 0, 'the server sent a heartbeat record');

  // Closing the session closes its upstream socket.
  await streamChannel.close();
  await waitUntil(() => sockets.size === 0, 3000, 'upstream close');

  // Polling fallback returns data and a heartbeat.
  const pollChannel = await openPipeChannel(base, target, { poll: true });
  const pollData = collectChannel(pollChannel);
  await pollChannel.send(Buffer.from('poll-echo'));
  await pollData.waitLength(9);
  assert.equal(pollData.bytes().toString('utf8'), 'poll-echo');
  await waitUntil(() => pollData.heartbeats.length > 0, 3000, 'poll heartbeat');
  await pollChannel.close();

  // A slow reader is paused, not dropped, when the downstream queue fills.
  const blastBody = Buffer.alloc(512 * 1024);
  for (let i = 0; i < blastBody.length; i += 1) blastBody[i] = (i * 17 + 3) & 255;
  const blastUpstream = net.createServer((socket) => {
    socket.once('data', () => {
      socket.write(blastBody);
    });
  });
  const blastPort = await listen(blastUpstream);
  t.after(() => close(blastUpstream));
  const blastChannel = await openPipeChannel(base, { host: '127.0.0.1', port: blastPort, secure: false, path: '/' }, { deferStream: true });
  try {
    await blastChannel.send(Buffer.from('go'));
    await delay(150);
    await blastChannel.startStreaming();
    const blastData = collectChannel(blastChannel);
    const done = await blastData.waitLength(blastBody.length, 15000);
    assert.ok(done.equals(blastBody), 'a full queue pauses upstream and loses nothing');
  } finally {
    await blastChannel.close();
  }

  // Same allow-list and path checks as the socket relay.
  const blockedOpen = await fetch(
    'http://127.0.0.1:' + blockedPort + '/__p/pipe/127.0.0.1:' + upstreamPort + '/echo?op=open&tls=0',
    { method: 'POST' }
  );
  assert.equal(blockedOpen.status, 403);
  const badTarget = await fetch(base + '/__p/pipe/127.0.0.1:99999/?op=open', { method: 'POST' });
  assert.equal(badTarget.status, 400);
  const unknown = await fetch(base + '/__p/pipe/127.0.0.1:' + upstreamPort + '/?op=poll&sid=nope', { method: 'GET' });
  assert.equal(unknown.status, 404);
});

