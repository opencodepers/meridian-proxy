'use strict';
const fs = require('node:fs');
const path = require('node:path');
const SRC_DIR = path.join(__dirname, '..', '..', 'src');
const CLIENT_FILES = ['client.js','client-rewrite.js','client-net.js','client-dom.js','client-wsproto.js','client-ws-frames.js','client-pipe-session.js','client-pipe-session-2.js','client-pipe-session-3.js','client-pipe.js','client-pipe-2.js','client-pipe-3.js','client-pipe-4.js','client-pipe-5a.js','client-pipe-5b.js','client-pipe-6a.js','client-pipe-6b.js'];
const CLIENT_BODY = CLIENT_FILES.map((file) => fs.readFileSync(path.join(SRC_DIR, file), 'utf8')).join('');
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitUntil(check, timeout = 10000, label = 'condition') {
  const started = Date.now();
  while (!check()) {
    if (Date.now() - started > timeout) throw new Error('timed out waiting for ' + label);
    await delay(10);
  }
}

function collectChannel(channel) {
  const chunks = [];
  const heartbeats = [];
  let waiters = [];
  channel.on('data', (chunk) => {
    chunks.push(chunk);
    const copy = waiters.slice();
    waiters = [];
    for (const waiter of copy) waiter();
  });
  channel.on('heartbeat', () => heartbeats.push(Date.now()));
  return {
    bytes() {
      return Buffer.concat(chunks);
    },
    length() {
      return chunks.reduce((sum, chunk) => sum + chunk.length, 0);
    },
    heartbeats,
    waitLength(length, timeout = 15000) {
      return new Promise((resolve, reject) => {
        if (this.length() >= length) {
          resolve(this.bytes());
          return;
        }
        const timer = setTimeout(() => {
          waiters = waiters.filter((waiter) => waiter !== onReady);
          reject(new Error('only received ' + this.length() + ' of ' + length + ' bytes'));
        }, timeout);
        const onReady = () => {
          if (this.length() >= length) {
            clearTimeout(timer);
            resolve(this.bytes());
          } else {
            waiters.push(onReady);
          }
        };
        waiters.push(onReady);
      });
    },
  };
}

function str8(value) {
  const bytes = Buffer.from(value, 'utf8');
  return Buffer.concat([Buffer.from([bytes.length]), bytes]);
}

function eaglercraftHandshake(username) {
  return Buffer.concat([
    Buffer.from([1, 2, 0, 1, 0, 5, 0, 1, 2, 254]),
    str8('EaglercraftX'),
    str8('1.20.6'),
    Buffer.from([0]),
    str8(username),
  ]);
}

function eaglercraftLogin(username, server) {
  return Buffer.concat([
    Buffer.from([4]),
    str8(username),
    str8(server || ''),
    str8(''),
    Buffer.from([0]),
    str8(''),
    Buffer.from([0]),
    Buffer.from([0]),
  ]);
}

function createBlockedWebSocket(calls) {
  function BlockedWebSocket(url) {
    calls+.push(url);
    this.url = url;
    this.readyState = 0;
    this.bufferedAmount = 0;
    const self = this;
    setTimeout(() => {
      self.readyState = 3;
      if (typeof self.onerror === 'function') self.onerror({ type: 'error', message: 'blocked by test' });
      if (typeof self.onclose === 'function') self.onclose({ type: 'close', code: 1006, wasClean: false });
    }, 5);
  }
  BlockedWebSocket.CONNECTING = 0;
  BlockedWebSocket.OPEN = 1;
  BlockedWebSocket.CLOSING = 2;
  BlockedWebSocket.CLOSED = 3;
  BlockedWebSocket.prototype.send = function () {
    throw new Error('blocked');
  };
  BlockedWebSocket.prototype.close = function () {};
  return BlockedWebSocket;
}

module.exports = { CLIENT_FILES, CLIENT_BODY, delay, waitUntil, collectChannel, str8, eaglercraftHandshake, eaglercraftLogin, createBlockedWebSocket };
