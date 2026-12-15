'use strict';
const { EventEmitter } = require('node:events');
function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

function parseRecordBuffer(state, chunk, onRecord) {
  state.buf = Buffer.concat([state.buf, chunk]);
  while (state.buf.length >= 5) {
    const type = state.buf[0];
    const len = state.buf.readUInt32BE(1);
    if (state.buf.length < 5 + len) break;
    const payload = Buffer.from(state.buf.subarray(5, 5 + len));
    state.buf = state.buf.subarray(5 + len);
    onRecord(type, payload);
  }
}
module.exports = { listen, close, parseRecordBuffer };
