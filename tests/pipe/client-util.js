'use strict';
const vm = require('node:vm');
const { CLIENT_BODY } = require('./util');
function loadClientInSandbox(pageUrl, nativeWebSocket, options = {}) {
  const page = new URL(pageUrl);
  const storage = options.storage || {};
  const fetchLog = options.fetchLog || [];
  function FakeElement() {}
  FakeElement.prototype.setAttribute = function () {};
  const localStorage = options.localStorage || {
    getItem(key) {
      return Object.prototype.hasOwnProperty.call(storage, key) ? storage[key] : null;
    },
    setItem(key, value) {
      storage[key] = String(value);
    },
    removeItem(key) {
      delete storage[key];
    },
  };
  const sandbox = {
    URL,
    location: {
      protocol: page.protocol,
      host: page.host,
      origin: page.origin,
      pathname: page.pathname,
      search: options.search === undefined ? page.search : options.search,
    },
    navigator: {},
    history: {},
    Element: FakeElement,
    XMLHttpRequest: function () {},
    WebSocket: nativeWebSocket,
    Worker: function () {},
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    Uint8Array,
    ArrayBuffer,
    TextEncoder,
    TextDecoder,
    AbortController,
    localStorage,
    btoa: (value) => Buffer.from(value, 'binary').toString('base64'),
    atob: (value) => Buffer.from(value, 'base64').toString('binary'),
    fetch(input, init) {
      const url = typeof input === 'string' ? new URL(input, pageUrl).href : input;
      fetchLog.push(url);
      const opts = init ? Object.assign({}, init) : {};
      if (opts.body && typeof opts.body === 'object' && typeof opts.body.byteLength === 'number') {
        opts.body = Buffer.from(opts.body.buffer, opts.body.byteOffset, opts.body.byteLength);
      }
      return global.fetch(url, opts);
    },
  };
  sandbox.window = sandbox;
  vm.runInNewContext(CLIENT_BODY, sandbox);
  return { sandbox, storage, fetchLog };
}

module.exports = { loadClientInSandbox };
