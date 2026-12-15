'use strict';
const { Duplex } = require('node:stream');
const { WebSocket } = require('ws');
const { PipeChannel } = require('./pipe-channel-helper');
async function openPipeChannel(proxyBase, target, options = {}) {
  const channel = new PipeChannel(proxyBase, target, options);
  await channel.open();
  return channel;
}

async function connectPipeWebSocket(proxyBase, target, options = {}) {
  const channel = new PipeChannel(proxyBase, target, {
    ...options,
    onData: (chunk) => {
      if (!duplex.destroyed) duplex.push(chunk);
    },
  });
  await channel.open();

  let closed = false;
  const duplex = new Duplex({
    read() {},
    write(chunk, encoding, callback) {
      channel.send(chunk).then(
        () => callback(),
        (error) => callback(error)
      );
    },
    final(callback) {
      channel.close().then(
        () => callback(),
        () => callback()
      );
    },
    destroy(error, callback) {
      if (!closed) {
        closed = true;
        channel.close().catch(() => {});
      }
      callback(error);
    },
  });
  duplex.setTimeout = function () {
    return this;
  };
  duplex.setNoDelay = function () {
    return this;
  };
  duplex.setKeepAlive = function () {
    return this;
  };
  duplex.ref = function () {
    return this;
  };
  duplex.unref = function () {
    return this;
  };

  channel.on('heartbeat', () => {
    duplex.emit('keepalive');
  });
  channel.on('close', () => {
    if (!duplex.destroyed) duplex.push(null);
  });
  channel.on('error', error => {
    if (!duplex.destroyed) duplex.destroy(error);
  });

  const hostHeader = target.host + ':' + target.port;
  const ws = new WebSocket('ws://' + hostHeader + (target.path || '/'), {
    createConnection: () => duplex,
    maxPayload: 64 * 1024 * 1024,
    handshakeTimeout: 15000,
    headers: {
      Host: hostHeader,
      Origin: (target.secure ? 'https://' : 'http://') + hostHeader,
    },
  });
  ws.pipeChannel = channel;
  ws.pipeDuplex = duplex;
  return ws;
}

function waitForWsOpen(ws, timeout = 20000) {
  return new Promise((resolve, reject) => {
    if (ws.readyState === WebSocket.OPEN) {
      resolve();
      return;
    }
    const timer = setTimeout(() => reject(new Error('socket did not open in time')), timeout);
    ws.once('open', () => {
      clearTimeout(timer);
      resolve();
    });
    ws.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function waitForMessage(ws, timeout = 20000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('no message arrived')), timeout);
    ws.once('message', (data, isBinary) => {
      clearTimeout(timer);
      resolve({ data: Buffer.from(data), isBinary });
    });
  });
}
module.exports = { openPipeChannel, connectPipeWebSocket, waitForWsOpen, waitForMessage };
