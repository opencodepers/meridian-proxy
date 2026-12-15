          }
          return response.json().catch(function () {
            return { ok: true };
          });
        });
      };
      post()
        .then(function (result) {
          if (result === null) return;
          if (closed) return;
          outQueue.shift();
          sending = false;
          if (entry.resolve) entry.resolve();
          pumpSend();
        })
        .catch(function (error) {
          if (closed) return;
          sending = false;
          stop();
          failAll(error && error.message ? error.message : 'send_failed');
          callbacks.onError(error && error.message ? error.message : 'send_failed');
        });
    }

    function sendBytes(bytes) {
      return new Promise(function (resolve, reject) {
        if (closed) {
          reject(new Error('pipe_closed'));
          return;
        }
        if (!bytes || bytes.length === 0) {
          resolve();
          return;
        }
        var pos = 0;
        while (pos < bytes.length) {
          var end = Math.min(bytes.length, pos + PIPE_CHUNK);
          var chunk = bytes.subarray(pos, end);
          pos = end;
          outQueue.push({
            buf: chunk,
            resolve: pos >= bytes.length ? resolve : null,
            reject: reject,
          });
        }
        pumpSend();
      });
    }

    function start() {
      return fetch(pipeUrl('open'), {
        method: 'POST',
        cache: 'no-store',
        body: new Uint8Array(0),
      })
        .then(function (response) {
          return response
            .json()
            .catch(function () {
              return {};
            })
            .then(function (body) {
              if (!response.ok || !body || !body.id) {
                throw new Error((body && body.detail) || (body && body.error) || 'open_failed');
              }
              sid = body.id;
              if (closed) {
                fetch(pipeUrl('close'), { method: 'POST', cache: 'no-store' }).catch(function () {});
                return null;
              }
              if (preferPoll) startPolling();
              else startStreaming();
              return sid;
            });
        });
    }

    function close() {
      if (closed) return Promise.resolve();
      var targetUrl = sid ? pipeUrl('close') : null;
      stop();
      if (!targetUrl) return Promise.resolve();
      return fetch(targetUrl, { method: 'POST', cache: 'no-store', body: new Uint8Array(0) })
        .catch(function () {})
        .then(function () {});
    }

    return {
      start: start,
      sendBytes: sendBytes,
      close: close,
      stop: stop,
      feedBufferForTest: feedBuffer,
      isClosed: function () {
        return closed;
      },
      hasSession: function () {
        return Boolean(sid);
      },
    };
  }

