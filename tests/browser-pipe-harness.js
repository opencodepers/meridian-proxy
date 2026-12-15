'use strict';

// Browser harness for the HTTPS pipe fallback. It serves a test page through
// the proxy. The page replaces window.WebSocket before the client hook loads,
// so the native attempt fails and the hook must fall back to the pipe.
// Open the printed URL in a browser and inspect window.__RESULT__.

const http = require('node:http');
const { WebSocketServer } = require('ws');
const { createServer } = require('../server');

const PORT = Number(process.env.PORT || 3000);

function listen(server, host) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, host, () => resolve(server.address().port));
  });
}

function makePage(upstreamPort) {
  return `<!doctype html>
<html>
<script>
(function () {
  window.__NATIVE_WS_TRIES__ = 0;
  function BlockedWebSocket(url) {
    window.__NATIVE_WS_TRIES__++;
    var self = this;
    self.url = String(url);
    self.readyState = 0;
    self.bufferedAmount = 0;
    setTimeout(function () {
      self.readyState = 3;
      if (typeof self.onerror === 'function') self.onerror({ type: 'error', message: 'simulated school WebSocket block' });
      if (typeof self.onclose === 'function') self.onclose({ type: 'close', code: 1006, wasClean: false, reason: 'simulated block' });
    }, 10);
  }
  BlockedWebSocket.CONNECTING = 0;
  BlockedWebSocket.OPEN = 1;
  BlockedWebSocket.CLOSING = 2;
  BlockedWebSocket.CLOSED = 3;
  BlockedWebSocket.prototype.send = function () { throw new Error('blocked'); };
  BlockedWebSocket.prototype.close = function () {};
  window.WebSocket = BlockedWebSocket;
})();
</script>
<head><meta charset="utf-8"><title>Pipe browser fallback test</title></head>
<body>
<h1 id="status">starting</h1>
<pre id="log"></pre>
<script>
(function () {
  var result = window.__RESULT__ = {
    done: false, opened: false, textEcho: false, binaryEcho: false,
    transport: null, nativeTries: 0, errors: [], bytes: 0
  };
  var log = document.getElementById('log');
  function add(line) { log.textContent += line + '\\n'; }
  var ws = new WebSocket('ws://127.0.0.1:${upstreamPort}/echo');
  ws.binaryType = 'arraybuffer';
  ws.onerror = function (event) {
    result.errors.push('ws error ' + (event && event.message ? event.message : ''));
    add('ws error');
  };
  ws.onclose = function (event) {
    result.closeCode = event.code;
    add('close ' + event.code + ' ' + event.reason);
  };
  ws.onopen = function () {
    result.opened = true;
    add('open, transport ' + window.__PX_LAST_TRANSPORT__);
    ws.send('hello-pipe');
  };
  ws.onmessage = function (event) {
    if (typeof event.data === 'string') {
      result.textEcho = event.data === 'hello-pipe';
      add('text echo: ' + event.data);
      var big = new Uint8Array(128 * 1024);
      for (var i = 0; i < big.length; i++) big[i] = i & 255;
      result.bytes = big.length;
      ws.send(big.buffer);
      return;
    }
    var got = new Uint8Array(event.data);
    var ok = got.length === result.bytes;
    if (ok) {
      for (var j = 0; j < got.length; j++) {
        if (got[j] !== (j & 255)) { ok = false; break; }
      }
    }
    result.binaryEcho = ok;
    result.binaryLength = got.length;
    result.transport = window.__PX_LAST_TRANSPORT__;
    result.nativeTries = window.__NATIVE_WS_TRIES__;
    result.storedMode = (function () { try { return localStorage.getItem('__px_ws_transport'); } catch (e) { return null; } })();
    result.done = true;
    var pass = result.opened && result.textEcho && result.binaryEcho && result.transport === 'pipe';
    document.getElementById('status').textContent = pass
      ? 'PASS transport=' + result.transport + ' nativeTries=' + result.nativeTries + ' binary=' + ok
      : 'FAIL';
    add('binary echo ok=' + ok + ' len=' + got.length + ' transport=' + result.transport + ' nativeTries=' + window.__NATIVE_WS_TRIES__ + ' stored=' + result.storedMode);
    ws.close();
  };
  setTimeout(function () {
    if (!result.done) {
      result.done = true;
      result.timeout = true;
      document.getElementById('status').textContent = 'TIMEOUT';
    }
  }, 20000);
})();
</script>
</body>
</html>`;
}

async function main() {
  let pageHtml = '';
  const upstream = http.createServer((req, res) => {
    if (req.url === '/test-page') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(pageHtml);
      return;
    }
    res.writeHead(404);
    res.end();
  });
  const wss = new WebSocketServer({ server: upstream, path: '/echo', maxPayload: 64 * 1024 * 1024 });
  wss.on('connection', (socket) => {
    socket.on('message', (data, isBinary) => socket.send(data, { binary: isBinary }));
  });
  const upstreamPort = await listen(upstream, '127.0.0.1');
  pageHtml = makePage(upstreamPort);

  const proxy = createServer({ allowPrivate: true, log: false });
  await new Promise((resolve, reject) => {
    proxy.once('error', reject);
    proxy.listen(PORT, '0.0.0.0', () => resolve());
  });

  const pathPart = '/p/http/127.0.0.1:' + upstreamPort + '/test-page';
  console.log('READY http://127.0.0.1:' + PORT + pathPart);
  console.log('PAGE_UPSTREAM_PORT ' + upstreamPort);
  console.log('Open the URL above through the public preview address.');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
