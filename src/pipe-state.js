'use strict';

const { RECORD, encodeRecord, sendJson } = require('./pipe-util');

function createPipeState(opts, sessions) {
  const deleted = new WeakSet();
  const state = { deleted, finishUpstream: null };

  state.isDeleted = function (session) {
    return deleted.has(session);
  };

  state.touch = function (session) {
    if (session.ended) return;
    if (session.idleTimer) clearTimeout(session.idleTimer);
    session.idleTimer = setTimeout(() => {
      session.idleTimer = null;
      if (session.ended || deleted.has(session)) return;
      if (session.streamRes || session.poller) {
        state.touch(session);
        return;
      }
      if (state.finishUpstream) {
        state.finishUpstream(session, { code: 1001, reason: 'idle_timeout', error: false });
      }
    }, opts.sessionIdleMs);
    if (session.idleTimer.unref) session.idleTimer.unref();
  };

  state.clearSessionTimers = function (session) {
    if (session.idleTimer) clearTimeout(session.idleTimer);
    if (session.heartbeatTimer) clearInterval(session.heartbeatTimer);
    if (session.endedTimer) clearTimeout(session.endedTimer);
    if (session.waiter && session.waiter.timer) clearTimeout(session.waiter.timer);
    session.idleTimer = null;
    session.heartbeatTimer = null;
    session.endedTimer = null;
    if (session.waiter) session.waiter = null;
  };

  state.deleteSession = function (session) {
    if (deleted.has(session)) return;
    deleted.add(session);
    sessions.delete(session.id);
    state.clearSessionTimers(session);
    state.detachStream(session);
    if (session.poller) {
      try {
        sendJson(session.poller.res, 200, { ok: true, closed: true });
      } catch {
        /* gone */
      }
      session.poller = null;
    }
    if (session.socket && !session.socket.destroyed) session.socket.destroy();
    for (const entry of session.writeQueue) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(Object.assign(new Error('session_closed'), { status: 410 }));
    }
    session.writeQueue = [];
    session.queue = [];
    session.queuedBytes = 0;
  };

  state.scheduleDelete = function (session) {
    if (deleted.has(session) || session.endedTimer) return;
    session.endedTimer = setTimeout(() => state.deleteSession(session), opts.endedTtlMs);
    if (session.endedTimer.unref) session.endedTimer.unref();
  };

  state.detachStream = function (session) {
    if (session.streamRes) {
      const old = session.streamRes;
      session.streamRes = null;
      session.streamPaused = false;
      if (!old.writableEnded) {
        try {
          old.end();
        } catch {
          /* gone */
        }
      }
    }
    if (session.heartbeatTimer) {
      clearInterval(session.heartbeatTimer);
      session.heartbeatTimer = null;
    }
  };

  state.maybeResumeUpstream = function (session) {
    if (session.ended || !session.socket || session.socket.destroyed) return;
    if (session.socket.isPaused() && session.queuedBytes < Math.floor(opts.maxDownstreamQueue / 2)) {
      session.socket.resume();
    }
  };

  state.finalRecordBuffer = function (session) {
    const info = session.endedInfo || { code: 1006, reason: 'closed', error: false };
    const payload = Buffer.from(
      JSON.stringify({
        code: info.code || 1000,
        reason: info.reason || '',
        detail: info.detail || '',
      })
    );
    return encodeRecord(info.error ? RECORD.error : RECORD.close, payload);
  };

  state.endStreamWithFinal = function (session) {
    const res = session.streamRes;
    if (!res || session.streamPaused) return;
    if (session.finalSent) return;
    session.finalSent = true;
    try {
      res.write(state.finalRecordBuffer(session));
      res.end();
    } catch {
      /* gone */
    }
    state.detachStream(session);
    state.scheduleDelete(session);
  };

  state.flushDownstream = function (session) {
    const res = session.streamRes;
    if (!res) {
      if (session.queue.length > 0) state.maybeResumeUpstream(session);
      return;
    }
    if (session.streamPaused || session.flushing) return;
    session.flushing = true;
    while (session.queue.length > 0) {
      const chunk = session.queue.shift();
      session.queuedBytes -= chunk.length;
      state.maybeResumeUpstream(session);
      session.lastWriteAt = Date.now();
      if (!res.write(encodeRecord(RECORD.data, chunk))) {
        session.flushing = false;
        session.streamPaused = true;
        res.once('drain', () => {
          session.streamPaused = false;
          state.flushDownstream(session);
        });
        return;
      }
    }
    session.flushing = false;
    if (session.ended) state.endStreamWithFinal(session);
    else state.maybeResumeUpstream(session);
  };

  state.startHeartbeat = function (session) {
    if (session.heartbeatTimer) clearInterval(session.heartbeatTimer);
    session.heartbeatTimer = setInterval(() => {
      if (!session.streamRes || session.streamPaused) return;
      if (session.queue.length > 0 || session.ended) return;
      if (Date.now() - session.lastWriteAt < opts.heartbeatMs) return;
      session.lastWriteAt = Date.now();
      try {
        if (!session.streamRes.write(encodeRecord(RECORD.heartbeat))) {
          session.streamPaused = true;
          session.streamRes.once('drain', () => {
            session.streamPaused = false;
            state.flushDownstream(session);
          });
        }
      } catch {
        /* stream close handles cleanup */
      }
    }, Math.max(250, Math.floor(opts.heartbeatMs / 2)));
    if (session.heartbeatTimer.unref) session.heartbeatTimer.unref();
  };

  return state;
}

module.exports = { createPipeState };
