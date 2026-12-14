'use strict';

const net = require('node:net');
const tls = require('node:tls');

const { isLoopbackOrPrivateHost } = require('./urls');

const PROBE_TIMEOUT = 8000;

/**
 * Read a socket address the way a player types it: "wss://host:port/path",
 * "host:port" or just "host".
 */
function parseRelayTarget(raw) {
  let text = String(raw || '').trim();
  if (!text) return null;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = 'wss://' + text;

  let url;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return null;
  if (url.username || url.password) return null;

  const secure = url.protocol === 'wss:';
  const port = Number(url.port || (secure ? 443 : 80));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;

  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!host) return null;

  return { host, port, secure, hostHeader: url.host, target: url };
}

function describeProbeError(error) {
  switch (error && error.code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return 'That name does not resolve. Check the address.';
    case 'ECONNREFUSED':
      return 'That host refused the connection. It may be offline or the port may be wrong.';
    case 'ECONNRESET':
      return 'That host closed the connection at once.';
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return 'That host cannot be reached from this server.';
    case 'ETIMEDOUT':
      return 'That host did not answer in time.';
    case 'CERT_HAS_EXPIRED':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
    case 'ERR_TLS_CERT_ALTNAME_INVALID':
      return 'The server certificate could not be verified.';
    default:
      return error && error.code ? 'Connection failed: ' + error.code + '.' : 'The connection failed.';
  }
}

/**
 * Try a TCP or TLS connection to the address. This does not do the WebSocket
 * handshake; it only says whether the server is reachable, so the Relay tab can
 * give a clear reason when the socket does not open.
 */
function probeRelayTarget(target, options = {}) {
  const allowPrivate = options.allowPrivate === true;
  const timeout = options.timeout || PROBE_TIMEOUT;

  if (!allowPrivate && isLoopbackOrPrivateHost(target.host)) {
    return Promise.resolve({
      ok: false,
      detail: 'That address is local or private. The proxy does not open such addresses.',
    });
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    const socket = target.secure
      ? tls.connect({ host: target.host, port: target.port, servername: target.host })
      : net.connect({ host: target.host, port: target.port });

    socket.setTimeout(timeout);
    socket.once('connect', () => {
      socket.destroy();
      finish({ ok: true, detail: 'The server answers on that address.' });
    });
    socket.once('secureConnect', () => {
      socket.destroy();
      finish({ ok: true, detail: 'The server answers, and its certificate is valid.' });
    });
    socket.once('timeout', () => {
      socket.destroy();
      finish({ ok: false, detail: 'That host did not answer in ' + Math.round(timeout / 1000) + ' s.' });
    });
    socket.once('error', (error) => {
      socket.destroy();
      finish({ ok: false, detail: describeProbeError(error) });
    });
  });
}

module.exports = { parseRelayTarget, probeRelayTarget, describeProbeError };
