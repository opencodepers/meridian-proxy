'use strict';

const { isLoopbackOrPrivateHost } = require('./urls');
const {
  PIPE_PREFIX,
  MAX_BODY,
  sendJson,
  describeConnectError,
} = require('./pipe-util');
const { parsePipeTarget, readBody, discardBody } = require('./pipe-target');

function createPipeRoutes(ctx) {
  const { opts, sessions, state, poll, write, openSession } = ctx;

  function middleware(req, res, next) {
    if (!req.originalUrl || !req.originalUrl.startsWith(PIPE_PREFIX)) {
      next();
      return;
    }

    const target = parsePipeTarget(req.originalUrl);
    if (!target) {
      sendJson(res, 400, { ok: false, error: 'bad_pipe_target' });
      return;
    }
    if (!opts.allowPrivate && isLoopbackOrPrivateHost(target.host)) {
      sendJson(res, 403, { ok: false, error: 'private_blocked', detail: 'Local and private addresses are blocked.' });
      return;
    }

    const op = target.op;
    if (op === 'open') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'use_post' });
        return;
      }
      discardBody(req);
      openSession(target)
        .then((session) => {
          sendJson(res, 200, { ok: true, id: session.id, heartbeatMs: opts.heartbeatMs });
        })
        .catch((error) => {
          sendJson(res, error && error.status ? error.status : 502, {
            ok: false,
            error: 'connect_failed',
            detail: describeConnectError(error),
          });
        });
      return;
    }

    if (!op) {
      sendJson(res, 400, { ok: false, error: 'missing_op' });
      return;
    }

    const session = target.sid ? sessions.get(target.sid) : null;
    if (!session || state.isDeleted(session)) {
      sendJson(res, 404, { ok: false, error: 'unknown_session' });
      return;
    }
    if (session.target.key !== target.key) {
      sendJson(res, 400, { ok: false, error: 'session_target_mismatch' });
      return;
    }
    state.touch(session);

    if (op === 'send') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'use_post' });
        return;
      }
      readBody(req, MAX_BODY)
        .then((body) => {
          if (body.length === 0) return { ok: true, bytes: 0 };
          return write.enqueueWrite(session, body).then(() => ({ ok: true, bytes: body.length }));
        })
        .then((result) => sendJson(res, 200, result))
        .catch((error) => {
          const status = error && error.status ? error.status : error && error.message === 'body_too_large' ? 413 : 502;
          sendJson(res, status, {
            ok: false,
            error: error && error.message ? error.message : 'send_failed',
          });
        });
      return;
    }

    if (op === 'close') {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'use_post' });
        return;
      }
      discardBody(req);
      if (opts.log) {
        process.stdout.write(`PIPE close ${session.id.slice(0, 8)} -> ${session.target.host}:${session.target.port}\n`);
      }
      write.finishUpstream(session, { code: 1000, reason: 'client_close', error: false });
      if (session.streamRes) state.flushDownstream(session);
      sendJson(res, 200, { ok: true });
      return;
    }

    if (op === 'stream') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'use_get' });
        return;
      }
      state.detachStream(session);
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'cache-control': 'no-store, no-transform',
        'x-accel-buffering': 'no',
      });
      res.flushHeaders();
      if (res.socket) {
        res.socket.setNoDelay(true);
        res.socket.setKeepAlive(true, 15000);
      }
      session.streamRes = res;
      session.streamPaused = false;
      session.flushing = false;
      session.lastWriteAt = Date.now();
      state.startHeartbeat(session);
      const cleanup = () => {
        if (session.streamRes === res) {
          session.streamRes = null;
          session.streamPaused = false;
          session.flushing = false;
          if (session.heartbeatTimer) {
            clearInterval(session.heartbeatTimer);
            session.heartbeatTimer = null;
          }
          if (session.ended) state.scheduleDelete(session);
          else state.touch(session);
        }
      };
      res.on('close', cleanup);
      res.on('error', cleanup);
      if (session.ended) state.endStreamWithFinal(session);
      else state.flushDownstream(session);
      return;
    }

    if (op === 'poll') {
      if (req.method !== 'GET') {
        sendJson(res, 405, { ok: false, error: 'use_get' });
        return;
      }
      if (session.poller) {
        const old = session.poller;
        session.poller = null;
        if (old.timer) clearTimeout(old.timer);
        if (!old.res.writableEnded) {
          try {
            old.res.end();
          } catch {
            /* gone */
          }
        }
      }
      const poller = { res, timer: null, timedOut: false };
      session.poller = poller;
      res.on('close', () => {
        if (session.poller === poller) {
          session.poller = null;
          if (poller.timer) clearTimeout(poller.timer);
        }
      });
      const finish = (timedOut) => {
        if (session.poller !== poller) return;
        poller.timedOut = timedOut;
        poll.respondPoll(session);
      };
      if (session.queue.length > 0 || session.ended) {
        finish(false);
      } else {
        poller.timer = setTimeout(() => finish(true), opts.pollWaitMs);
        if (poller.timer.unref) poller.timer.unref();
      }
      return;
    }

    sendJson(res, 400, { ok: false, error: 'unknown_op' });
  }

  function closeAll() {
    for (const session of Array.from(sessions.values())) {
      state.deleteSession(session);
    }
  }

  return { middleware, closeAll };
}

module.exports = { createPipeRoutes };
