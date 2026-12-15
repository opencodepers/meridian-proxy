'use strict';

const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const compression = require('compression');

const { createProxy } = require('./proxy');
const { errorPage } = require('./pages');
const { toProxyPath, unproxyUrl } = require('./urls');
const { parseRelayTarget, probeRelayTarget } = require('./probe');
const { createPipeEndpoint } = require('./pipe');
const pkg = require('../package.json');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const HOME_FILE = path.join(PUBLIC_DIR, 'index.html');
const CLIENT_FILES = [
  'client.js',
  'client-rewrite.js',
  'client-net.js',
  'client-dom.js',
  'client-wsproto.js',
  'client-ws-frames.js',
  'client-pipe-session.js',
  'client-pipe-session-2.js',
  'client-pipe-session-3.js',
  'client-pipe.js',
  'client-pipe-2.js',
  'client-pipe-3.js',
  'client-pipe-4.js',
  'client-pipe-5a.js',
  'client-pipe-5b.js',
  'client-pipe-6a.js',
  'client-pipe-6b.js',
].map((name) => path.join(__dirname, name));

function createApp(options = {}) {
  const opts = {
    allowPrivate: options.allowPrivate === undefined ? process.env.PROXY_ALLOW_PRIVATE === '1' : options.allowPrivate,
    insecureUpstream:
      options.insecureUpstream === undefined ? process.env.PROXY_TLS_VERIFY === '0' : options.insecureUpstream,
    log: options.log === undefined ? process.env.PROXY_LOG !== '0' : options.log,
  };

  const homeHtml = fs.readFileSync(HOME_FILE);
  const clientScript = Buffer.concat(CLIENT_FILES.map((file) => fs.readFileSync(file)));
  const { middleware, handleUpgrade } = createProxy(opts);
  const pipe = createPipeEndpoint({ ...opts, ...(options.pipe || {}) });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);

  app.use(
    compression({
      filter(req, res) {
        if (req.path && req.path.startsWith('/__p/pipe/')) return false;
        const type = String(res.getHeader('content-type') || '');
        if (/text\/event-stream/i.test(type)) return false;
        return compression.filter(req, res);
      },
    })
  );

  if (opts.log) {
    app.use((req, res, next) => {
      const started = Date.now();
      res.on('finish', () => {
        const target = req.pxTarget ? ' -> ' + req.pxTarget.host : '';
        process.stdout.write(
          `${req.method} ${req.originalUrl}${target} ${res.statusCode} ${Date.now() - started}ms\n`
        );
      });
      next();
    });
  }

  app.get('/', (req, res) => {
    res.setHeader('cache-control', 'no-store');
    res.type('html').send(homeHtml);
  });

  app.get('/healthz', (req, res) => {
    res.setHeader('cache-control', 'no-store');
    res.json({
      status: 'ok',
      name: pkg.name,
      version: pkg.version,
      uptime: Math.round(process.uptime()),
    });
  });

  // The Relay tab asks first whether the server answers, so a failed socket can
  // say why instead of only "it did not open".
  app.get('/__p/probe', async (req, res) => {
    res.setHeader('cache-control', 'no-store');
    const target = parseRelayTarget(req.query.target || req.query.url || '');
    if (!target) {
      res.status(400).json({ ok: false, detail: 'That is not a socket address. Try wss://host:port/path.' });
      return;
    }
    const result = await probeRelayTarget(target, { allowPrivate: opts.allowPrivate });
    res.status(result.ok ? 200 : 502).json(result);
  });

  app.use(pipe.middleware);

  app.use(express.static(PUBLIC_DIR, { index: false, maxAge: '300s' }));

  app.get('/__p/client.js', (req, res) => {
    res.setHeader('content-type', 'application/javascript; charset=utf-8');
    res.setHeader('cache-control', 'public, max-age=300');
    res.send(clientScript);
  });

  app.get('/favicon.ico', (req, res) => {
    res.status(204).end();
  });

  app.use('/p', middleware);

  // Some page code builds a root-relative URL that skips the client hook, for
  // example CSS injected by a script. Send it to the same site as the page.
  app.use((req, res, next) => {
    if (req.path === '/' || req.path === '/healthz' || req.path === '/favicon.ico') return next();
    if (req.path.startsWith('/__p/') || req.path.startsWith('/p/')) return next();
    const referer = unproxyUrl(req.headers.referer);
    if (!referer) return next();
    const target = toProxyPath(req.originalUrl, referer);
    if (!target) return next();
    res.redirect(307, target);
  });

  app.use((req, res) => {
    res.status(404).type('html').send(
      errorPage({
        status: 404,
        title: 'This page is not here',
        message: 'The proxy has no page at this address. Start at the address bar.',
      })
    );
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) {
      next(error);
      return;
    }
    res.status(500).type('html').send(
      errorPage({
        status: 500,
        title: 'The proxy hit an error',
        message: 'This request failed inside the proxy.',
        detail: error && error.message ? error.message : '',
      })
    );
  });

  return { app, proxy: { handleUpgrade, closePipe: pipe.closeAll } };
}

module.exports = { createApp };
