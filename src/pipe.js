'use strict';

const crypto = require('node:crypto');

const {
  PIPE_PREFIX,
  RECORD,
  MAX_DOWNSTREAM_QUEUE,
  MAX_UPSTREAM_QUEUE,
  HEARTBEAT_MS,
  POLL_WAIT_MS,
  CONNECT_TIMEOUT_MS,
  SESSION_IDLE_MS,
  ENDED_TTL_MS,
  WRITE_TIMEOUT_MS,
  describeConnectError,
} = require('./pipe-util');
const { connectUpstream } = require('./pipe-target');
const { createPipeState } = require('./pipe-state');
const { createPipePoll } = require('./pipe-poll');
const { createPipeWrite } = require('./pipe-write');
const { createPipeRoutes } = require('./pipe-routes');

function createPipeEndpoint(options = {}) {
  const opts = {
    allowPrivate: options.allowPrivate === true,
    insecureUpstream: options.insecureUpstream === true,
    log: options.log !== false,
    maxDownstreamQueue:
      Number.isFinite(options.maxDownstreamQueue) && options.maxDownstreamQueue > 0
        ? options.maxDownstreamQueue
        : MAX_DOWNSTREAM_QUEUE,
    maxUpstreamQueue:
      Number.isFinite(options.maxUpstreamQueue) && options.maxUpstreamQueue > 0
        ? options.maxUpstreamQueue
        : MAX_UPSTREAM_QUEUE,
    heartbeatMs:
      Number.isFinite(options.heartbeatMs) && options.heartbeatMs > 0 ? options.heartbeatMs : HEARTBEAT_MS,
    pollWaitMs: Number.isFinite(options.pollWaitMs) && options.pollWaitMs > 0 ? options.pollWaitMs : POLL_WAIT_MS,
    connectTimeoutMs:
      Number.isFinite(options.connectTimeoutMs) && options.connectTimeoutMs > 0
        ? options.connectTimeoutMs
        : CONNECT_TIMEOUT_MS,
    sessionIdleMs:
      Number.isFinite(options.sessionIdleMs) && options.sessionIdleMs > 0 ? options.sessionIdleMs : SESSION_IDLE_MS,
    endedTtlMs: Number.isFinite(options.endedTtlMs) && options.endedTtlMs > 0 ? options.endedTtlMs : ENDED_TTL_MS,
    writeTimeoutMs:
      Number.isFinite(options.writeTimeoutMs) && options.writeTimeoutMs > 0
        ? options.writeTimeoutMs
        : WRITE_TIMEOUT_MS,
  };
  const sessions = new Map();
  const state = createPipeState(opts, sessions);
  const poll = createPipePoll(opts, state);
  const write = createPipeWrite(opts, state, poll);
  state.finishUpstream = write.finishUpstream;

  function openSession(target) {
    return connectUpstream(target, opts).then((socket) => {
      const session = {
        id: crypto.randomBytes(16).toString('hex'),
        target,
        socket,
        queue: [],
        queuedBytes: 0,
        writeQueue: [],
        writeBytes: 0,
        writing: false,
        streamRes: null,
        streamPaused: false,
        flushing: false,
        poller: null,
        heartbeatTimer: null,
        idleTimer: null,
        endedTimer: null,
        ended: false,
        endedInfo: null,
        finalSent: false,
        lastWriteAt: Date.now(),
      };
      sessions.set(session.id, session);
      state.touch(session);
      socket.on('data', (chunk) => {
        if (session.ended || state.isDeleted(session)) return;
        session.queue.push(chunk);
        session.queuedBytes += chunk.length;
        if (session.queuedBytes >= opts.maxDownstreamQueue) socket.pause();
        if (session.streamRes) state.flushDownstream(session);
        else poll.notifyPoll(session);
      });
      socket.on('end', () => {
        write.finishUpstream(session, { code: 1000, reason: 'upstream_end', error: false });
      });
      socket.on('close', () => {
        if (!session.ended) {
          write.finishUpstream(session, { code: 1006, reason: 'upstream_closed', error: false });
        }
      });
      socket.on('error', (error) => {
        write.finishUpstream(session, {
          code: 1011,
          reason: 'upstream_error',
          error: true,
          detail: describeConnectError(error),
        });
      });
      if (opts.log) {
        process.stdout.write(
          `PIPE open ${session.id.slice(0, 8)} -> ${target.host}:${target.port}${target.secure ? ' tls' : ''}\n`
        );
      }
      return session;
    });
  }

  const routes = createPipeRoutes({ opts, sessions, state, poll, write, openSession });
  return { middleware: routes.middleware, closeAll: routes.closeAll, sessions };
}

module.exports = { PIPE_PREFIX, RECORD, createPipeEndpoint };
