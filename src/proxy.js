'use strict';

const { Transform } = require('node:stream');
const { StringDecoder } = require('node:string_decoder');
const httpProxy = require('http-proxy');

const { parseProxyPath, unproxyUrl, isLoopbackOrPrivateHost } = require('./urls');
const {
  rewriteHtml,
  rewriteCss,
  rewriteJsText,
  rewriteLocation,
  rewriteLinkHeader,
  rewriteSetCookie,
  createHtmlStreamInjector,
} = require('./rewrite');
const { errorPage } = require('./pages');

const MAX_BUFFERED_HTML = 12 * 1024 * 1024;

const DROP_HEADERS = new Set([
  'content-encoding',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'upgrade',
  'alt-svc',
  'expect-ct',
  'nel',
  'report-to',
  'strict-transport-security',
  'public-key-pins',
  'x-frame-options',
  'x-content-type-options',
]);

function isHtmlType(type) {
  return /^\s*(text\/html|application\/xhtml\+xml)/i.test(type || '');
}
function isSvgType(type) {
  return /^\s*image\/svg\+xml/i.test(type || '');
}
function isCssType(type) {
  return /^\s*text\/css/i.test(type || '');
}
function isJsType(type) {
  return /^\s*(application|text)\/(javascript|ecmascript|x-javascript)/i.test(type || '');
}
function isJsonType(type) {
  return /^\s*(application|text)\/([\w.+-]*\+)?json/i.test(type || '');
}
function isEventStream(type) {
  return /^\s*text\/event-stream/i.test(type || '');
}

function withUtf8(type) {
  return type.replace(/;\s*charset=[^;]*/i, '') + '; charset=utf-8';
}

function socketOrigin(scheme, host) {
  return scheme === 'https' || scheme === 'wss' ? 'https://' + host : 'http://' + host;
}

function prepareRequestHeaders(req, target) {
  // Keep the address the browser used. req.headers.host becomes the site's host
  // below, and responses need the public address to build absolute URLs.
  if (!req.pxPublicHost) req.pxPublicHost = req.headers.host || '';
  if (req.pxSecure === undefined) {
    const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
    req.pxSecure = Boolean(req.secure) || proto === 'https';
  }
  req.headers['accept-encoding'] = 'identity';
  req.headers.host = target.host;
  if (req.headers.origin) req.headers.origin = socketOrigin(target.scheme, target.host);
  if (req.headers.referer) {
    const real = unproxyUrl(req.headers.referer);
    if (real) req.headers.referer = real;
  }
  for (const header of ['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'cf-connecting-ip']) {
    delete req.headers[header];
  }
}

function createTextRewriter(kind, pageUrl, proxyOrigin) {
  const decoder = new StringDecoder('utf8');
  const rewrite = (text) =>
    kind === 'css' ? rewriteCss(text, { pageUrl }) : rewriteJsText(text, pageUrl, proxyOrigin);
  let tail = '';

  return new Transform({
    transform(chunk, encoding, callback) {
      const text = tail + decoder.write(chunk);
      if (text.length < 1024) {
        tail = text;
        callback();
        return;
      }
      let cut = text.length - 128;
      const floor = Math.max(0, text.length - 4096);
      let i = cut;
      while (i > floor && !/[\s"'(){}<>;,=]/.test(text[i])) i -= 1;
      if (i > floor) cut = i + 1;
      const head = text.slice(0, cut);
      tail = text.slice(cut);
      callback(null, head ? rewrite(head) : '');
    },
    flush(callback) {
      const text = tail + decoder.end();
      tail = '';
      callback(null, text ? rewrite(text) : '');
    },
  });
}

function sendError(res, status, details) {
  if (res.headersSent) {
    res.destroy();
    return;
  }
  res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
  });
  res.end(errorPage({ status, ...details }));
}

function createProxy(options) {
  const opts = {
    allowPrivate: options.allowPrivate === true,
    insecureUpstream: options.insecureUpstream === true,
    log: options.log !== false,
  };

  const proxy = httpProxy.createProxyServer({
    changeOrigin: true,
    secure: !opts.insecureUpstream,
    selfHandleResponse: true,
    xfwd: false,
    ws: false,
  });

  proxy.on('proxyRes', (proxyRes, req, res) => {
    handleUpstreamResponse(proxyRes, req, res, opts);
  });

  proxy.on('error', (error, req, res) => {
    const targetUrl = req && req.pxTarget ? req.pxTarget.target.href : '';
    const status = error && error.code === 'ETIMEDOUT' ? 504 : 502;
    if (res && typeof res.writeHead === 'function') {
      sendError(res, status, {
        title: 'This site did not answer',
        message: 'The proxy could not connect to the site.',
        detail: describeUpstreamError(error),
        url: targetUrl,
      });
    }
  });

  const wsProxy = httpProxy.createProxyServer({
    changeOrigin: true,
    secure: !opts.insecureUpstream,
    xfwd: false,
    ws: true,
  });

  wsProxy.on('error', (error, req, socket) => {
    closeSocket(socket, 502, 'Bad Gateway');
  });

  wsProxy.on('open', (upstreamSocket) => {
    upstreamSocket.on('error', () => {
      /* the close handler on our side reports this */
    });
  });

  function middleware(req, res, next) {
    const parsed = parseProxyPath(req.originalUrl || req.url);
    if (!parsed) {
      sendError(res, 400, {
        title: 'This address is not valid',
        message: 'A proxy address looks like /p/https/example.com/page.',
        detail: 'The scheme must be http, https, ws or wss.',
      });
      return;
    }

    if (!opts.allowPrivate && isLoopbackOrPrivateHost(parsed.target.hostname)) {
      sendError(res, 403, {
        title: 'This address is blocked',
        message: 'The proxy does not open local or private network addresses.',
        detail: 'Set PROXY_ALLOW_PRIVATE=1 if you need that on your own machine.',
        url: parsed.target.href,
      });
      return;
    }

    if (parsed.missingSlash) {
      const path = (req.originalUrl || req.url).split('?')[0] + '/' + parsed.search;
      res.redirect(301, path);
      return;
    }

    req.pxTarget = parsed;
    prepareRequestHeaders(req, parsed);
    req.url = parsed.path + parsed.search;

    const upstreamScheme = parsed.scheme === 'https' || parsed.scheme === 'wss' ? 'https' : 'http';
    try {
      proxy.web(req, res, { target: upstreamScheme + '://' + parsed.host });
    } catch (error) {
      sendError(res, 502, {
        title: 'This site did not answer',
        message: 'The proxy could not start the request.',
        detail: describeUpstreamError(error),
        url: parsed.target.href,
      });
    }
  }

  function handleUpgrade(req, socket, head) {
    socket.on('error', () => {
      /* client left */
    });

    const requested = req.originalUrl || req.url;
    const parsed = parseProxyPath(requested);
    if (!parsed) {
      closeSocket(socket, 400, 'Bad Request');
      return;
    }
    if (!opts.allowPrivate && isLoopbackOrPrivateHost(parsed.target.hostname)) {
      closeSocket(socket, 403, 'Forbidden');
      return;
    }

    req.pxTarget = parsed;
    req.headers.host = parsed.host;
    if (req.headers.origin) req.headers.origin = socketOrigin(parsed.scheme, parsed.host);
    if (req.headers.referer) {
      const real = unproxyUrl(req.headers.referer);
      if (real) req.headers.referer = real;
    }
    req.url = parsed.path + parsed.search;

    const secure = parsed.scheme === 'https' || parsed.scheme === 'wss';
    if (opts.log) {
      process.stdout.write(`WS ${requested} -> ${parsed.host}\n`);
    }
    try {
      wsProxy.ws(req, socket, head, { target: (secure ? 'wss' : 'ws') + '://' + parsed.host });
    } catch (error) {
      closeSocket(socket, 502, 'Bad Gateway');
    }
  }

  return { middleware, handleUpgrade };
}

function handleUpstreamResponse(proxyRes, req, res, opts) {
  const target = req.pxTarget;
  const pageUrl = target ? target.target.href : '';
  const status = proxyRes.statusCode || 502;
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const isSecure = req.pxSecure === undefined ? Boolean(req.secure) || forwardedProto === 'https' : req.pxSecure;
  const proxyOrigin = (isSecure ? 'https://' : 'http://') + (req.pxPublicHost || req.headers.host || '');

  const headers = {};
  for (const [rawKey, value] of Object.entries(proxyRes.headers)) {
    const key = rawKey.toLowerCase();
    if (DROP_HEADERS.has(key)) continue;
    if (key.startsWith('content-security-policy')) continue;
    if (key.startsWith('cross-origin-')) continue;
    if (key.startsWith('access-control-')) continue;
    if (key === 'location' || key === 'set-cookie' || key === 'link') continue;
    headers[key] = value;
  }

  const contentType = String(headers['content-type'] || '');
  const location = proxyRes.headers.location;
  if (location) headers['location'] = rewriteLocation(location, pageUrl);

  const cookies = proxyRes.headers['set-cookie'];
  if (cookies && target) {
    headers['set-cookie'] = cookies.map((cookie) => rewriteSetCookie(cookie, target, isSecure));
  }

  const link = proxyRes.headers.link;
  if (link) headers.link = rewriteLinkHeader(link, pageUrl);

  res.statusCode = status;
  for (const [key, value] of Object.entries(headers)) {
    try {
      res.setHeader(key, value);
    } catch (error) {
      /* skip a header Node rejects */
    }
  }

  const noBody = req.method === 'HEAD' || status === 204 || status === 304;
  if (noBody) {
    res.end();
    proxyRes.resume();
    return;
  }

  res.on('close', () => {
    if (!proxyRes.destroyed) proxyRes.destroy();
  });

  if (isEventStream(contentType)) {
    proxyRes.pipe(res);
    return;
  }

  if (isHtmlType(contentType) || isSvgType(contentType)) {
    res.setHeader('content-type', withUtf8(contentType));
    const svg = isSvgType(contentType);
    const declaredLength = Number(proxyRes.headers['content-length']);
    const knownLarge = !svg && Number.isFinite(declaredLength) && declaredLength > MAX_BUFFERED_HTML;

    if (knownLarge) {
      const injector = createHtmlStreamInjector(pageUrl);
      injector.on('error', () => res.destroy());
      proxyRes.on('error', () => res.destroy());
      proxyRes.pipe(injector).pipe(res);
      return;
    }

    let chunks = [];
    let size = 0;
    let streamed = false;
    let injector = null;

    const startStreaming = (prefix) => {
      streamed = true;
      if (svg) {
        res.write(prefix);
        return;
      }
      injector = createHtmlStreamInjector(pageUrl);
      injector.on('error', () => res.destroy());
      injector.pipe(res);
      injector.write(prefix);
    };

    const finish = () => {
      if (streamed) {
        if (injector) injector.end();
        else res.end();
        return;
      }
      const text = Buffer.concat(chunks).toString('utf8');
      chunks = [];
      const body = svg
        ? rewriteHtml(text, { pageUrl, inject: false })
        : rewriteHtml(text, { pageUrl });
      res.end(body);
    };

    proxyRes.on('data', (chunk) => {
      if (streamed) {
        if (injector) {
          if (!injector.write(chunk)) {
            proxyRes.pause();
            injector.once('drain', () => proxyRes.resume());
          }
        } else if (!res.write(chunk)) {
          proxyRes.pause();
          res.once('drain', () => proxyRes.resume());
        }
        return;
      }
      chunks.push(chunk);
      size += chunk.length;
      if (size > MAX_BUFFERED_HTML) {
        const prefix = Buffer.concat(chunks);
        chunks = [];
        startStreaming(prefix);
      }
    });
    proxyRes.on('end', finish);
    proxyRes.on('error', () => res.destroy());
    return;
  }

  if (isCssType(contentType) || isJsType(contentType) || isJsonType(contentType)) {
    res.setHeader('content-type', withUtf8(contentType));
    const kind = isCssType(contentType) ? 'css' : 'js';
    const rewriter = createTextRewriter(kind, pageUrl, proxyOrigin);
    proxyRes.pipe(rewriter);
    rewriter.pipe(res);
    rewriter.on('error', () => res.destroy());
    proxyRes.on('error', () => res.destroy());
    return;
  }

  proxyRes.pipe(res);
  proxyRes.on('error', () => res.destroy());
}

function describeUpstreamError(error) {
  const code = error && error.code ? String(error.code) : '';
  switch (code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return 'The domain name could not be resolved. Check the address.';
    case 'ECONNREFUSED':
      return 'The server refused the connection on that port.';
    case 'ECONNRESET':
      return 'The server closed the connection early.';
    case 'ETIMEDOUT':
    case 'ESOCKETTIMEDOUT':
      return 'The server took too long to answer.';
    case 'CERT_HAS_EXPIRED':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
      return 'The site certificate could not be verified.';
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return 'The server could not be reached from this network.';
    default:
      return code ? 'Error ' + code + '.' : 'The connection failed.';
  }
}

function closeSocket(socket, status, text) {
  try {
    socket.write('HTTP/1.1 ' + status + ' ' + text + '\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  } catch (error) {
    /* socket already gone */
  }
  socket.destroy();
}

module.exports = { createProxy };
