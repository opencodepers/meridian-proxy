'use strict';
const { WebSocket } = require('ws');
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
module.exports = { waitForWsOpen, waitForMessage };
