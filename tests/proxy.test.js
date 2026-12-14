'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const { createServer } = require('../server');

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

const PAGE = [
  '<!doctype html><html><head>',
  '<link rel="stylesheet" href="/style.css">',
  '<script src="/app.js"></script>',
  '</head><body><a href="https://example.com/next">next</a><img srcset="/a.png 1x, /b.png 2x"></body></html>',
].join('');

test('the proxy serves rewritten HTML, CSS, JS, redirects and cookies', async (t) => {
  const upstream = http.createServer((req, res) => {
    if (req.url === '/page') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(PAGE);
      return;
    }
    if (req.url === '/style.css') {
      res.writeHead(200, { 'content-type': 'text/css' });
      res.end('body{background:url(/bg.png)}');
      return;
    }
    if (req.url === '/app.js') {
      res.writeHead(200, { 'content-type': 'application/javascript' });
      res.end('fetch("/api/me"); var u = "/plain.js"; var abs = "http://' + req.headers.host + '/abs";');
      return;
    }
    if (req.url === '/go') {
      res.writeHead(302, { location: '/landing' });
      res.end();
      return;
    }
    if (req.url === '/cookie') {
      res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': ['sid=abc; Domain=127.0.0.1; Path=/; HttpOnly'] });
      res.end('ok');
      return;
    }
    if (req.url === '/blob') {
      const body = Buffer.alloc(512 * 1024);
      for (let i = 0; i < body.length; i += 1) body[i] = i % 251;
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': String(body.length) });
      res.end(body);
      return;
    }
    if (req.url === '/echo-headers') {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
      res.end(JSON.stringify({ referer: req.headers.referer, origin: req.headers.origin, host: req.headers.host }));
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('not found');
  });

  const upstreamPort = await listen(upstream);
  const proxy = createServer({ allowPrivate: true, log: false });
  const proxyPort = await listen(proxy);

  t.after(async () => {
    await close(proxy);
    await close(upstream);
  });

  const base = 'http://127.0.0.1:' + proxyPort;
  const target = 'http://127.0.0.1:' + upstreamPort;
  const proxied = base + '/p/http/127.0.0.1:' + upstreamPort;

  const page = await fetch(proxied + '/page');
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.ok(html.includes('/p/http/127.0.0.1:' + upstreamPort + '/style.css'));
  assert.ok(html.includes('/__p/client.js'));
  assert.ok(html.includes('/p/https/example.com/next'));

  const css = await (await fetch(proxied + '/style.css')).text();
  assert.ok(css.includes('url(/p/http/127.0.0.1:' + upstreamPort + '/bg.png)'), css);

  const js = await (await fetch(proxied + '/app.js')).text();
  assert.ok(js.includes('fetch("/api/me")'), 'relative fetch is left to the client hook');
  assert.ok(js.includes('var u = "/plain.js"'), 'relative url kept');
  assert.ok(
    js.includes('var abs = "http://127.0.0.1:' + proxyPort + '/p/http/127.0.0.1:' + upstreamPort + '/abs"'),
    'absolute same-site url stays absolute so new URL() works: ' + js
  );

  const redirect = await fetch(proxied + '/go', { redirect: 'manual' });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('location'), '/p/http/127.0.0.1:' + upstreamPort + '/landing');

  const cookie = await fetch(proxied + '/cookie');
  const setCookie = cookie.headers.get('set-cookie');
  assert.ok(setCookie.includes('Path=/p/http/127.0.0.1:' + upstreamPort), setCookie);
  assert.ok(!/domain=/i.test(setCookie), setCookie);

  const blob = Buffer.from(await (await fetch(proxied + '/blob')).arrayBuffer());
  assert.equal(blob.length, 512 * 1024, 'binary body is complete');

  const headers = await (
    await fetch(proxied + '/echo-headers', {
      headers: {
        referer: base + '/p/http/127.0.0.1:' + upstreamPort + '/page',
        origin: base,
      },
    })
  ).json();
  assert.equal(headers.host, '127.0.0.1:' + upstreamPort);
  assert.equal(headers.referer, target + '/page');
  assert.equal(headers.origin, target);

  const leaked = await fetch(base + '/textures/leak.png', {
    headers: { referer: base + '/p/http/127.0.0.1:' + upstreamPort + '/page' },
    redirect: 'manual',
  });
  assert.equal(leaked.status, 307, 'asset that skipped the rewriter goes to its site');
  assert.equal(leaked.headers.get('location'), '/p/http/127.0.0.1:' + upstreamPort + '/textures/leak.png');

  const missing = await fetch(base + '/p/http/127.0.0.1:1/');
  assert.equal(missing.status, 502);
  assert.ok((await missing.text()).includes('This site did not answer'));
});

test('health, home page and client script are served', async (t) => {
  const proxy = createServer({ allowPrivate: true, log: false });
  const proxyPort = await listen(proxy);
  t.after(() => close(proxy));
  const base = 'http://127.0.0.1:' + proxyPort;

  const health = await fetch(base + '/healthz');
  assert.equal(health.status, 200);
  assert.equal((await health.json()).status, 'ok');

  const home = await (await fetch(base + '/')).text();
  assert.ok(home.includes('value="https://bloxd.io"'), 'address bar defaults to bloxd.io');
  assert.ok(home.includes('data-tab="relay"'), 'the start page has a Relay tab');
  assert.ok(home.includes('/home.js'), 'the start page loads its script');

  const styles = await fetch(base + '/home.css');
  assert.equal(styles.status, 200);
  assert.match(styles.headers.get('content-type'), /text\/css/);

  const client = await fetch(base + '/__p/client.js');
  assert.equal(client.status, 200);
  assert.match(client.headers.get('content-type'), /javascript/);
  const clientBody = await client.text();
  assert.ok(clientBody.includes('XMLHttpRequest.prototype.open'));
  assert.ok(clientBody.includes('NativeWebSocket'));
  assert.ok(clientBody.includes('__PX_REWRITE_SOCKET__'), 'sockets have their own rewriter');
  assert.ok(clientBody.includes(':80$'), 'a bare host with port 80 means ws');
});

test('a host with no trailing slash is redirected to one', async (t) => {
  const proxy = createServer({ allowPrivate: true, log: false });
  const proxyPort = await listen(proxy);
  t.after(() => close(proxy));

  const response = await fetch('http://127.0.0.1:' + proxyPort + '/p/https/example.com', { redirect: 'manual' });
  assert.equal(response.status, 301);
  assert.equal(response.headers.get('location'), '/p/https/example.com/');
});
