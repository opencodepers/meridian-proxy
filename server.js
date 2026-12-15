'use strict';

const http = require('node:http');
const { createApp } = require('./src/app');

function createServer(options = {}) {
  const { app, proxy } = createApp(options);
  const server = http.createServer(app);
  server.closePipe = () => {
    if (proxy.closePipe) proxy.closePipe();
  };

  server.on('upgrade', (req, socket, head) => {
    proxy.handleUpgrade(req, socket, head);
  });

  server.on('clientError', (error, socket) => {
    try {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    } catch (writeError) {
      socket.destroy();
    }
  });

  return server;
}

function start() {
  const port = Number(process.env.PORT || 3000);
  const server = createServer();

  server.listen(port, '0.0.0.0', () => {
    console.log(`Meridian Proxy is listening on http://localhost:${port}`);
    console.log(`Start page: http://localhost:${port}/  (defaults to https://bloxd.io)`);
  });

  const shutdown = (signal) => {
    console.log(`${signal} received, closing.`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 8000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  return server;
}

if (require.main === module) start();

module.exports = { createServer };
