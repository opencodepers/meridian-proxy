          .then(function (response) {
            if (closed) return null;
            if (!response.ok) throw new Error('poll status ' + response.status);
            return response.arrayBuffer();
          })
          .then(function (buffer) {
            if (closed || !buffer) return;
            pollFails = 0;
            feedBuffer(buffer);
            if (!closed) pollTimer = setTimeout(loop, 0);
          })
          .catch(function (error) {
            if (closed) return;
            pollFails += 1;
            if (pollFails >= 6) {
              stop();
              callbacks.onError(error && error.message ? error.message : 'poll_failed');
              return;
            }
            pollTimer = setTimeout(loop, Math.min(2000, 150 * pollFails));
          });
      };
      loop();
    }

    function startStreaming() {
      if (closed) return;
      var abort;
      try {
        abort = new AbortController();
      } catch (error) {
        startPolling();
        return;
      }
      streamAbort = abort;
      var gotRecord = false;
      var sawHeaders = false;
      var fallback = function () {
        if (closed || polling) return;
        if (streamAbort === abort) streamAbort = null;
        if (streamIdleTimer) clearTimeout(streamIdleTimer);
        streamIdleTimer = null;
        startPolling();
      };
      var watchdog = function () {
        if (closed || polling) return;
        if (!gotRecord) fallback();
      };
      streamIdleTimer = setTimeout(function () {
        if (!sawHeaders) fallback();
      }, 6000);
      fetch(pipeUrl('stream'), { method: 'GET', cache: 'no-store', signal: abort.signal })
        .then(function (response) {
          if (closed) return;
          if (!response || !response.ok || !response.body || typeof response.body.getReader !== 'function') {
            fallback();
            return;
          }
          sawHeaders = true;
          if (streamIdleTimer) clearTimeout(streamIdleTimer);
          streamIdleTimer = setTimeout(watchdog, 8000);
          var reader = response.body.getReader();
          streamReader = reader;
          var pump = function () {
            reader
              .read()
              .then(function (result) {
                if (closed) return;
                if (result.done) {
                  fallback();
                  return;
                }
                gotRecord = true;
                if (streamIdleTimer) clearTimeout(streamIdleTimer);
                streamIdleTimer = setTimeout(watchdog, 8000);
                var bytes = result.value instanceof Uint8Array ? result.value : new Uint8Array(result.value);
                feed(bytes);
                pump();
              })
              .catch(function () {
                if (!closed) fallback();
              });
          };
          pump();
        })
        .catch(function () {
          if (!closed) fallback();
        });
    }

    function pumpSend() {
      if (sending || closed || outQueue.length === 0 || !sid) return;
      sending = true;
      var entry = outQueue[0];
      var post = function () {
        if (closed) {
          sending = false;
          return Promise.resolve(null);
        }
        return fetch(pipeUrl('send'), {
          method: 'POST',
          cache: 'no-store',
          headers: { 'content-type': 'application/octet-stream' },
          body: entry.buf,
        }).then(function (response) {
          if (closed) return null;
          if (response.status === 429) {
            return new Promise(function (resolve) {
              setTimeout(resolve, 60);
            }).then(post);
          }
          if (!response.ok) {
            return response
              .json()
              .catch(function () {
                return {};
              })
              .then(function (body) {
                throw new Error(body.error || 'send status ' + response.status);
              });
