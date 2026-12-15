'use strict';
function createBlockedWebSocket(calls) {
  function BlockedWebSocket(url) {
    calls.push(url);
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

module.exports = { createBlockedWebSocket };
