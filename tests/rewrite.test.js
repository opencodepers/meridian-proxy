'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { toProxyPath, parseProxyPath, unproxyUrl, isLoopbackOrPrivateHost } = require('../src/urls');
const {
  rewriteHtml,
  rewriteCss,
  rewriteJsText,
  rewriteLocation,
  rewriteLinkHeader,
  rewriteSetCookie,
  createHtmlStreamInjector,
} = require('../src/rewrite');

const PAGE = 'https://bloxd.io/play';

test('toProxyPath keeps the scheme, host, path and query', () => {
  assert.equal(toProxyPath('https://bloxd.io/'), '/p/https/bloxd.io/');
  assert.equal(toProxyPath('https://bloxd.io/a/b?x=1&y=2'), '/p/https/bloxd.io/a/b?x=1&y=2');
  assert.equal(toProxyPath('http://example.com:8080/x'), '/p/http/example.com:8080/x');
  assert.equal(toProxyPath('wss://bloxd.io/socket'), '/p/wss/bloxd.io/socket');
  assert.equal(toProxyPath('/relative', 'https://bloxd.io/dir/page'), '/p/https/bloxd.io/relative');
  assert.equal(toProxyPath('mailto:hi@example.com'), null);
  assert.equal(toProxyPath('https://user:pass@example.com/'), null);
});

test('parseProxyPath reads a proxy path back', () => {
  const parsed = parseProxyPath('/p/https/bloxd.io/a/b?x=1');
  assert.equal(parsed.scheme, 'https');
  assert.equal(parsed.host, 'bloxd.io');
  assert.equal(parsed.path, '/a/b');
  assert.equal(parsed.search, '?x=1');
  assert.equal(parsed.target.href, 'https://bloxd.io/a/b?x=1');
  assert.equal(parsed.missingSlash, false);
});

test('parseProxyPath handles a host with no path and a port', () => {
  const bare = parseProxyPath('/p/https/bloxd.io');
  assert.equal(bare.path, '/');
  assert.equal(bare.missingSlash, true);

  const port = parseProxyPath('/p/http/127.0.0.1:9000/socket?a=1');
  assert.equal(port.host, '127.0.0.1:9000');
  assert.equal(port.target.href, 'http://127.0.0.1:9000/socket?a=1');
});

test('parseProxyPath rejects bad input', () => {
  for (const bad of ['/p/', '/p/https/', '/p/ftp/example.com/', '/p/https/user@host/x', '/other', '/p/https/../x']) {
    assert.equal(parseProxyPath(bad), null, bad);
  }
});

test('unproxyUrl turns a proxy URL into the real URL', () => {
  assert.equal(unproxyUrl('http://proxy.local/p/https/bloxd.io/x?y=1'), 'https://bloxd.io/x?y=1');
  assert.equal(unproxyUrl('https://bloxd.io/x'), null);
});

test('private and loopback hosts are detected', () => {
  for (const host of ['localhost', '127.0.0.1', '10.0.0.5', '192.168.1.9', '172.20.0.1', '::1', 'app.local']) {
    assert.equal(isLoopbackOrPrivateHost(host), true, host);
  }
  for (const host of ['bloxd.io', '8.8.8.8', '203.0.113.9']) {
    assert.equal(isLoopbackOrPrivateHost(host), false, host);
  }
});

test('HTML links, assets, inline style and srcset are rewritten', () => {
  const html = [
    '<!doctype html><html><head>',
    '<base href="/">',
    '<link rel="stylesheet" href="/app.css">',
    '<script src="/static/js/main.js" integrity="sha384-abc"></script>',
    '</head><body>',
    '<a href="https://bloxd.io/play?x=1&amp;y=2">play</a>',
    '<img src="/logo.png" srcset="/logo.png 1x, /logo2.png 2x">',
    '<div style="background-image:url(&quot;/bg.png&quot;)"></div>',
    '<a href="#top">top</a><a href="mailto:x@y.z">mail</a>',
    '</body></html>',
  ].join('');

  const out = rewriteHtml(html, { pageUrl: PAGE });

  assert.ok(out.includes('href="/p/https/bloxd.io/play?x=1&amp;y=2"'), 'absolute href');
  assert.ok(out.includes('src="/p/https/bloxd.io/static/js/main.js"'), 'root relative script');
  assert.ok(out.includes('href="/p/https/bloxd.io/app.css"'), 'stylesheet');
  assert.ok(out.includes('srcset="/p/https/bloxd.io/logo.png 1x, /p/https/bloxd.io/logo2.png 2x"'), 'srcset');
  assert.ok(out.includes('url(&quot;/p/https/bloxd.io/bg.png&quot;)'), 'inline style url');
  assert.ok(!out.includes('<base'), 'base tag removed');
  assert.ok(!out.includes('integrity='), 'integrity removed');
  assert.ok(out.includes('href="#top"'), 'hash link kept');
  assert.ok(out.includes('href="mailto:x@y.z"'), 'mailto kept');
});

test('HTML gets the client script and the config before app scripts', () => {
  const html = '<html><head><script src="/app.js"></script></head><body><p>hi</p></body></html>';
  const out = rewriteHtml(html, { pageUrl: PAGE });
  const injectAt = out.indexOf('/__p/client.js');
  const appAt = out.indexOf('/app.js');
  assert.ok(injectAt > 0, 'client script injected');
  assert.ok(appAt > 0, 'app script still there');
  assert.ok(injectAt < out.indexOf('/p/https/bloxd.io/app.js'), 'client script comes first');
  assert.ok(out.includes('window.__PX__='), 'config injected');
  assert.ok(out.includes('https://bloxd.io/play'), 'config holds the page url');
});

async function runStreamingInjector(html, chunks) {
  const injector = createHtmlStreamInjector(PAGE);
  const out = [];
  injector.on('data', (chunk) => out.push(chunk));
  const done = new Promise((resolve, reject) => {
    injector.on('end', resolve);
    injector.on('error', reject);
  });
  for (const chunk of chunks) injector.write(Buffer.from(chunk));
  injector.end(Buffer.from(html));
  await done;
  return Buffer.concat(out).toString('utf8');
}

test('the streaming injector handles a head or script tag split across chunks', async () => {
  const splitHead = await runStreamingInjector('ad><script>var app = 1;</script>', ['<html><he']);
  assert.ok(splitHead.includes('<head><script>window.__PX__='), splitHead);
  assert.ok(splitHead.includes('window.__PX__='), 'hook is injected');
  assert.ok(splitHead.indexOf('/__p/client.js') < splitHead.indexOf('var app = 1;'), 'hook comes first');
  assert.ok(!splitHead.includes('<he<script'), 'head tag stayed intact');

  const splitScript = await runStreamingInjector('ipt>var app = 2;</script>', ['<html><body><scr']);
  assert.ok(splitScript.includes('<script>window.__PX__='), splitScript);
  assert.ok(splitScript.indexOf('/__p/client.js') < splitScript.indexOf('var app = 2;'), 'hook comes first');
  assert.ok(splitScript.includes('<script>var app = 2;</script>'), 'original script tag stayed intact');
});

test('HTML comments, inline scripts and text are left alone', () => {
  const html = '<html><head></head><body><!-- <img src="/a.png"> --><script>var x = "<p>";</script><p>5 < 6</p></body></html>';
  const out = rewriteHtml(html, { pageUrl: PAGE });
  assert.ok(out.includes('<!-- <img src="/a.png"> -->'));
  assert.ok(out.includes('var x = "<p>";'));
  assert.ok(out.includes('<p>5 < 6</p>'));
});

test('meta refresh and form action are rewritten', () => {
  const html = '<meta http-equiv="refresh" content="0; url=/next"><form action="/send"></form>';
  const out = rewriteHtml(html, { pageUrl: PAGE });
  assert.ok(out.includes('url=/p/https/bloxd.io/next'), out);
  assert.ok(out.includes('action="/p/https/bloxd.io/send"'), out);
});

test('CSS url() and @import are rewritten', () => {
  const css = [
    '@import "/other.css";',
    'a { background: url( /img.png ) no-repeat; }',
    'b { background: url("data:image/png;base64,AAA"); }',
    'c { filter: url(#svg-filter); }',
    'd { mask: url(https://fonts.example.com/f.woff); }',
  ].join('\n');
  const out = rewriteCss(css, { pageUrl: PAGE });
  assert.ok(out.includes('@import "/p/https/bloxd.io/other.css"'));
  assert.ok(out.includes('url(/p/https/bloxd.io/img.png)'));
  assert.ok(out.includes('url("data:image/png;base64,AAA")'), 'data url untouched');
  assert.ok(out.includes('url(#svg-filter)'), 'fragment untouched');
  assert.ok(out.includes('url(/p/https/fonts.example.com/f.woff)'), 'cross origin proxied');
});

const PROXY = 'https://proxy.example.com';

test('JS text rewrites same-origin http(s) URLs only', () => {
  const js = 'fetch("https://bloxd.io/api?x=1"); var u = "https://notbloxd.io/x"; var w = "wss://bloxd.io/socket";';
  const out = rewriteJsText(js, PAGE, PROXY);
  assert.ok(out.includes('"https://proxy.example.com/p/https/bloxd.io/api?x=1"'), out);
  assert.ok(out.includes('"https://notbloxd.io/x"'), 'other host untouched');
  assert.ok(out.includes('"wss://bloxd.io/socket"'), 'websocket left to the client hook');
});

test('a rewritten JS URL is still a valid absolute URL', () => {
  const out = rewriteJsText('var redirect = "https://bloxd.io/auth-callback/discord";', PAGE, PROXY);
  const value = /"([^"]+)"/.exec(out)[1];
  assert.equal(new URL(value).origin, 'https://proxy.example.com');
  assert.equal(new URL(value).pathname, '/p/https/bloxd.io/auth-callback/discord');
});

test('a plain http URL keeps its own scheme in the proxy path', () => {
  const out = rewriteJsText('"http://bloxd.io:8080/x"', PAGE, PROXY);
  assert.equal(out, '"https://proxy.example.com/p/http/bloxd.io:8080/x"');
});

test('JS text does not rewrite a lookalike host', () => {
  const out = rewriteJsText('"https://bloxd.io.evil.example/x"', PAGE, PROXY);
  assert.equal(out, '"https://bloxd.io.evil.example/x"');
});

test('redirects, link headers and cookies are rewritten', () => {
  assert.equal(rewriteLocation('/login', PAGE), '/p/https/bloxd.io/login');
  assert.equal(rewriteLocation('https://bloxd.io/next', PAGE), '/p/https/bloxd.io/next');
  assert.equal(
    rewriteLinkHeader('</app.css>; rel=preload; as=style, <https://cdn.example.com/a.js>; rel=preload', PAGE),
    '</p/https/bloxd.io/app.css>; rel=preload; as=style, </p/https/cdn.example.com/a.js>; rel=preload'
  );

  const target = parseProxyPath('/p/https/bloxd.io/');
  const cookie = rewriteSetCookie('sid=abc; Domain=.bloxd.io; Path=/; HttpOnly; SameSite=Lax', target, true);
  assert.ok(cookie.includes('sid=abc'));
  assert.ok(cookie.includes('Path=/p/https/bloxd.io'));
  assert.ok(!/domain/i.test(cookie), 'domain dropped');
  assert.ok(!/Path=\/;/.test(cookie), 'path replaced');

  const lax = rewriteSetCookie('sid=abc; SameSite=None; Secure', target, false);
  assert.ok(lax.includes('SameSite=Lax'), 'SameSite=None is unsafe on plain http');
  assert.ok(!/Secure/.test(lax), 'secure dropped on plain http');
});
