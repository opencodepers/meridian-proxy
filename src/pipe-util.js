'use strict';

const PIPE_PREFIX = '/__p/pipe/';
const RECORD = { data: 1, heartbeat: 2, error: 3, close: 4 };

const MAX_BODY = 256 * 1024;
const MAX_DOWNSTREAM_QUEUE = 512 * 1024;
const MAX_UPSTREAM_QUEUE = 512 * 1024;
const HEARTBEAT_MS = 2500;
const POLL_WAIT_MS = 2500;
const CONNECT_TIMEOUT_MS = 10000;
const SESSION_IDLE_MS = 120000;
const ENDED_TTL_MS = 15000;
const WRITE_TIMEOUT_MS = 30000;

function encodeRecord(type, payload) {
  const body = payload ? (Buffer.isBuffer(payload) ? payload : Buffer.from(payload)) : Buffer.alloc(0);
  const out = Buffer.allocUnsafe(5 + body.length);
  out[0] = type;
  out.writeUInt32BE(body.length, 1);
  body.copy(out, 5);
  return out;
}

function sendJson(res, status, value) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(body.length),
  });
  res.end(body);
}

function describeConnectError(error) {
  const code = error && error.code ? String(error.code) : '';
  switch (code) {
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return 'The domain name could not be resolved.';
    case 'ECONNREFUSED':
      return 'The server refused the connection on that port.';
    case 'ECONNRESET':
      return 'The server closed the connection early.';
    case 'ETIMEDOUT':
      return 'The server took too long to answer.';
    case 'CERT_HAS_EXPIRED':
    case 'UNABLE_TO_VERIFY_LEAF_SIGNATURE':
    case 'DEPTH_ZERO_SELF_SIGNED_CERT':
      return 'The server certificate could not be verified.';
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return 'The server could not be reached from this network.';
    default:
      return code ? 'Connection error ' + code + '.' : 'The connection failed.';
  }
}

module.exports = {
  PIPE_PREFIX,
  RECORD,
  MAX_BODY,
  MAX_DOWNSTREAM_QUEUE,
  MAX_UPSTREAM_QUEUE,
  HEARTBEAT_MS,
  POLL_WAIT_MS,
  CONNECT_TIMEOUT_MS,
  SESSION_IDLE_MS,
  ENDED_TTL_MS,
  WRITE_TIMEOUT_MS,
  encodeRecord,
  sendJson,
  describeConnectError,
};
