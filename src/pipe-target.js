'use strict';

const net = require('node:net');
const tls = require('node:tls');
const { PIPE_PREFIX } = require('./pipe-util');

function parsePipeTarget(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.startsWith(PIPE_PREFIX)) return null;

  const queryAt = rawUrl.indexOf('?');
  const pathPart = queryAt === -1 ? rawUrl : rawUrl.slice(0, queryAt);
  let searchParams;
  try {
    searchParams = new URL(rawUrl, 'http://pipe.local').searchParams;
  } catch {
    return null;
  }

  const rest = pathPart.slice(PIPE_PREFIX.length);
  if (!rest) return null;
  const slash = rest.indexOf('/');
  const hostPort = slash === -1 ? rest : rest.slice(0, slash);
  const path = slash === -1 ? '/' : rest.slice(slash);
  if (!hostPort) return null;
  if (!/^[a-z0-9._~%!$&'()*+,;=:@[\]-]+$/i.test(hostPort)) return null;
  if (hostPort.includes('..') || hostPort === '.' || hostPort === ':') return null;

  let url;
  try {
    url = new URL('wss://' + hostPort + path);
  } catch {
    return null;
  }
  if (!url.hostname || url.username || url.password) return null;

  const tlsParam = searchParams.get('tls');
  const hasPort = Boolean(url.port);
  const port = Number(url.port || (tlsParam === '0' ? 80 : 443));
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const secure = tlsParam === '1' || (tlsParam !== '0' && (port === 443 || !hasPort));

  return {
    host: url.hostname,
    port,
    secure,
    hostHeader: url.host,
    path: url.pathname + url.search,
    key: url.hostname.toLowerCase() + ':' + port + ':' + (secure ? 'tls' : 'tcp'),
    op: searchParams.get('op') || '',
    sid: searchParams.get('sid') || '',
  };
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const finish = (error, value) => {
      if (done) return;
      done = true;
      if (error) reject(error);
      else resolve(value);
    };
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        finish(Object.assign(new Error('body_too_large'), { status: 413 }));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => finish(null, Buffer.concat(chunks)));
    req.on('error', (error) => finish(error));
  });
}

function discardBody(req) {
  req.resume();
}

function connectUpstream(target, opts) {
  return new Promise((resolve, reject) => {
    const socket = target.secure
      ? tls.connect({
          host: target.host,
          port: target.port,
          servername: net.isIP(target.host) ? undefined : target.host,
          rejectUnauthorized: !opts.insecureUpstream,
        })
      : net.connect({ host: target.host, port: target.port });

    socket.setNoDelay(true);
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      socket.destroy();
      reject(Object.assign(new Error('connect_timeout'), { code: 'ETIMEDOUT' }));
    }, opts.connectTimeoutMs);
    if (timer.unref) timer.unref();

    const onConnect = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.removeListener('error', onError);
      resolve(socket);
    };
    const onError = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      reject(error);
    };
    socket.once('error', onError);
    if (target.secure) socket.once('secureConnect', onConnect);
    else socket.once('connect', onConnect);
  });
}

module.exports = { parsePipeTarget, readBody, discardBody, connectUpstream };
