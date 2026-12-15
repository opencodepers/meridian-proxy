'use strict';

const { RECORD, encodeRecord } = require('./pipe-util');

function createPipePoll(opts, state) {
  function takePollPayload(session, limit) {
    if (session.queue.length === 0) return null;
    const parts = [];
    let total = 0;
    while (session.queue.length > 0) {
      const chunk = session.queue[0];
      if (parts.length > 0 && total + chunk.length > limit) break;
      session.queue.shift();
      session.queuedBytes -= chunk.length;
      parts.push(encodeRecord(RECORD.data, chunk));
      total += chunk.length;
      if (total >= limit) break;
    }
    state.maybeResumeUpstream(session);
    return Buffer.concat(parts);
  }

  function respondPoll(session) {
    const poller = session.poller;
    if (!poller) return;
    session.poller = null;
    if (poller.timer) clearTimeout(poller.timer);
    const res = poller.res;
    if (res.writableEnded || res.destroyed) return;
    const parts = [];
    const data = takePollPayload(session, 256 * 1024);
    if (data) parts.push(data);
    if (session.queue.length === 0 && session.ended) {
      if (!session.finalSent) {
        session.finalSent = true;
        parts.push(state.finalRecordBuffer(session));
      }
      state.scheduleDelete(session);
    }
    if (parts.length === 0) {
      if (poller.timedOut) parts.push(encodeRecord(RECORD.heartbeat));
      else if (session.queue.length > 0) {
        const more = takePollPayload(session, 256 * 1024);
        if (more) parts.push(more);
      }
    }
    if (parts.length === 0) parts.push(encodeRecord(RECORD.heartbeat));
    const body = Buffer.concat(parts);
    res.writeHead(200, {
      'content-type': 'application/octet-stream',
      'cache-control': 'no-store, no-transform',
      'content-length': String(body.length),
    });
    res.end(body);
    state.touch(session);
  }

  function notifyPoll(session) {
    if (session.poller) respondPoll(session);
  }

  return { takePollPayload, respondPoll, notifyPoll };
}

module.exports = { createPipePoll };
