'use strict';

const net = require('node:net');

const PREFIX = '/p/';
const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'ws:', 'wss:']);

function parseAbsolute(value, base) {
  let url;
  try {
    url = base ? new URL(value, base) : new URL(value);
  } catch {
    return null;
  }
  if (!ALLOWED_PROTOCOLS.has(url.protocol)) return null;
  if (url.username || url.password) return null;
  return url;
}

/**
 * Turn an absolute URL into a proxy path: https://bloxd.io/game -> /p/https/bloxd.io/game
 */
function toProxyPath(value, base) {
  const url = value instanceof URL ? value : parseAbsolute(String(value), base);
  if (!url) return null;
  if (url.username || url.password) return null;
  return PREFIX + url.protocol.slice(0, -1) + '/' + url.host + (url.pathname || '/') + url.search;
}

/**
 * Read a proxy path back into its parts. Returns null when the path is not a
 * proxy path or the target is not a plain http(s)/ws(s) URL.
 */
function parseProxyPath(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.indexOf(PREFIX) !== 0) return null;

  const queryAt = rawUrl.indexOf('?');
  const pathPart = queryAt === -1 ? rawUrl : rawUrl.slice(0, queryAt);
  const search = queryAt === -1 ? '' : rawUrl.slice(queryAt);

  const rest = pathPart.slice(PREFIX.length);
  const schemeSlash = rest.indexOf('/');
  if (schemeSlash < 1) return null;

  const scheme = rest.slice(0, schemeSlash).toLowerCase();
  if (scheme !== 'http' && scheme !== 'https' && scheme !== 'ws' && scheme !== 'wss') return null;

  const afterScheme = rest.slice(schemeSlash + 1);
  const hostSlash = afterScheme.indexOf('/');
  const host = hostSlash === -1 ? afterScheme : afterScheme.slice(0, hostSlash);
  const path = hostSlash === -1 ? '/' : afterScheme.slice(hostSlash);

  if (!host || !/^[a-z0-9._~%!$&'()*+,;=:@[\]-]+$/i.test(host)) return null;
  if (host.includes('..') || host === '.' || host === ':') return null;

  let target;
  try {
    target = new URL(scheme + '://' + host + path + search);
  } catch {
    return null;
  }
  if (target.username || target.password) return null;

  return {
    scheme,
    host,
    path,
    search,
    target,
    missingSlash: hostSlash === -1,
  };
}

/** Return the real URL behind a proxy URL, or null. */
function unproxyUrl(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  const direct = parseProxyPath(raw);
  if (direct) return direct.target.href;
  try {
    const url = new URL(raw);
    if (!url.pathname.startsWith(PREFIX)) return null;
    const inner = parseProxyPath(url.pathname + url.search);
    return inner ? inner.target.href : null;
  } catch {
    return null;
  }
}

function isLoopbackOrPrivateHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (host === 'localhost' || host.endsWith('.localhost')) return true;
  if (host.endsWith('.local') || host.endsWith('.internal')) return true;

  const family = net.isIP(host);
  if (family === 4) {
    const p = host.split('.').map(Number);
    if (p[0] === 0 || p[0] === 10 || p[0] === 127) return true;
    if (p[0] === 169 && p[1] === 254) return true;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
    return false;
  }
  if (family === 6) {
    if (host === '::1' || host === '::') return true;
    if (host.startsWith('::ffff:')) return isLoopbackOrPrivateHost(host.slice(7));
    if (/^(fc|fd|fe80)/.test(host)) return true;
    return false;
  }
  return false;
}

module.exports = {
  PREFIX,
  toProxyPath,
  parseProxyPath,
  unproxyUrl,
  isLoopbackOrPrivateHost,
};
