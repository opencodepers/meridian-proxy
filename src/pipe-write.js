'use strict';

function createPipeWrite(opts, state, poll) {
  function finishUpstream(session, info) {
    if (session.ended) return;
    session.ended = true;
    session.endedInfo = info;
    session.writing = false;
    session.writeBytes = 0;
    if (session.idleTimer) clearTimeout(session.idleTimer);
    session.idleTimer = null;
    for (const entry of session.writeQueue) {
      if (entry.timer) clearTimeout(entry.timer);
      entry.reject(Object.assign(new Error('upstream_closed'), { status: 410 }));
    }
    session.writeQueue = [];
    session.writeBytes = 0;
    if (session.socket && !session.socket.destroyed) session.socket.destroy();
    if (session.streamRes) state.flushDownstream(session);
    else poll.notifyPoll(session);
    state.scheduleDelete(session);
  }

  function pumpWrites(session) {
    if (session.writing || session.ended || state.isDeleted(session)) return;
    const entry = session.writeQueue[0];
    if (!entry) return;
    if (session.writeBytes > 0 && session.writeBytes + entry.buf.length > opts.maxUpstreamQueue) return;
    session.writing = true;
    session.writeBytes += entry.buf.length;
    let finished = false;
    const done = (error) => {
      if (finished) return;
      finished = true;
      if (entry.timer) clearTimeout(entry.timer);
      session.writing = false;
      session.writeBytes -= entry.buf.length;
      const index = session.writeQueue.indexOf(entry);
      if (index !== -1) session.writeQueue.splice(index, 1);
      if (error) entry.reject(error);
      else entry.resolve();
      pumpWrites(session);
    };
    entry.timer = setTimeout(() => {
      done(Object.assign(new Error('upstream_busy'), { status: 429 }));
    }, opts.writeTimeoutMs);
    if (entry.timer.unref) entry.timer.unref();
    if (!session.socket || session.socket.destroyed) {
      done(Object.assign(new Error('upstream_closed'), { status: 410 }));
      return;
    }
    try {
      session.socket.write(entry.buf, (error) => done(error || null));
    } catch (error) {
      done(error);
    }
  }

  function enqueueWrite(session, buf) {
    if (session.ended) {
      return Promise.reject(Object.assign(new Error('upstream_closed'), { status: 410 }));
    }
    return new Promise((resolve, reject) => {
      const entry = { buf, resolve, reject, timer: null };
      session.writeQueue.push(entry);
      if (session.writeQueue.length > 256) {
        session.writeQueue.pop();
        reject(Object.assign(new Error('queue_full'), { status: 429 }));
        return;
      }
      pumpWrites(session);
    });
  }

  return { finishUpstream, pumpWrites, enqueueWrite };
}

module.exports = { createPipeWrite };
