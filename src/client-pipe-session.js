  // --- HTTPS pipe session ----------------------------------------------------
  var PIPE_RECORD = { data: 1, heartbeat: 2, error: 3, close: 4 };
  var PIPE_CHUNK = 32 * 1024;

  function pxCreatePipeSession(target, callbacks, options) {
    var opts = options || {};
    var sid = null;
    var closed = false;
    var preferPoll = !!opts.poll;
    var polling = false;
    var streamAbort = null;
    var streamReader = null;
    var streamIdleTimer = null;
    var pollTimer = null;
    var pollFails = 0;
    var recordBuf = new Uint8Array(0);
    var outQueue = [];
    var sending = false;

    function pipeUrl(op) {
      var base = target.pipeBase;
      var sep = base.indexOf('?') === -1 ? '?' : '&';
      var query = sep + 'op=' + encodeURIComponent(op) + '&tls=' + (target.secure ? '1' : '0');
      if (sid) query += '&sid=' + encodeURIComponent(sid);
      return base + query;
    }

    function clearTimers() {
      if (streamIdleTimer) clearTimeout(streamIdleTimer);
      if (pollTimer) clearTimeout(pollTimer);
      streamIdleTimer = null;
      pollTimer = null;
    }

    function stopStream() {
      if (streamAbort) {
        try {
          streamAbort.abort();
        } catch (error) {
          /* ignore */
        }
      }
      streamAbort = null;
      streamReader = null;
      if (streamIdleTimer) clearTimeout(streamIdleTimer);
      streamIdleTimer = null;
    }

    function failAll(message) {
      while (outQueue.length > 0) {
        var entry = outQueue.shift();
        if (entry && entry.reject) entry.reject(new Error(message || 'pipe_closed'));
      }
    }

    function stop() {
      if (closed) return;
      closed = true;
      clearTimers();
      stopStream();
      failAll('pipe_closed');
    }

    function deliverRecords() {
      while (recordBuf.length >= 5) {
        var type = recordBuf[0];
        var len =
          ((recordBuf[1] << 24) | (recordBuf[2] << 16) | (recordBuf[3] << 8) | recordBuf[4]) >>> 0;
        if (recordBuf.length < 5 + len) return;
        var payload = recordBuf.slice(5, 5 + len);
        recordBuf = recordBuf.slice(5 + len);
        if (type === PIPE_RECORD.data) {
          if (payload.length > 0) callbacks.onData(payload);
        } else if (type === PIPE_RECORD.heartbeat) {
          /* keep-alive only */
        } else if (type === PIPE_RECORD.error) {
          var detail = '';
          try {
            detail = JSON.parse(pxUtf8Decode(payload)).detail || 'pipe_error';
          } catch (error) {
            detail = 'pipe_error';
          }
          stop();
          callbacks.onError(detail);
          return;
        } else if (type === PIPE_RECORD.close) {
          var info = {};
          try {
            info = JSON.parse(pxUtf8Decode(payload));
          } catch (error) {
            info = {};
          }
          stop();
          callbacks.onClose(info || {});
          return;
        }
      }
    }

    function feed(bytes) {
      if (closed || !bytes || bytes.length === 0) return false;
      recordBuf = pxConcatBytes(recordBuf, bytes);
      deliverRecords();
      return !closed;
    }

    function feedBuffer(buffer) {
      if (closed) return;
      if (buffer instanceof Uint8Array) feed(buffer);
      else feed(new Uint8Array(buffer));
    }

    function startPolling() {
      if (closed || polling) return;
      polling = true;
      stopStream();
      recordBuf = new Uint8Array(0);
      var loop = function () {
        if (closed) return;
        fetch(pipeUrl('poll'), { method: 'GET', cache: 'no-store' })
