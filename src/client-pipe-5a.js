      }
      activeNative = ws;
      try {
        ws.binaryType = binaryType;
      } catch (error) {
        /* ignore */
      }
      ws.onopen = function () {
        if (activeNative !== ws) return;
        nativeOpened = true;
        pxRememberTransport('socket');
        setState(1);
        flushPreOpen();
        callHandlers('open', {});
      };
      ws.onmessage = function (event) {
        if (activeNative !== ws) return;
        callHandlers('message', { data: event.data, origin: '', lastEventId: '', ports: [] });
      };
      ws.onerror = function () {
        if (activeNative !== ws) return;
        if (!nativeOpened) {
          switchToPipe();
          return;
        }
        callHandlers('error', { message: 'WebSocket error' });
      };
      ws.onclose = function (event) {
        if (activeNative !== ws) return;
        if (!nativeOpened) {
          switchToPipe();
          return;
        }
        activeNative = null;
        setState(3);
        callHandlers('close', {
          code: event && event.code ? event.code : 1006,
          reason: event && event.reason ? event.reason : '',
          wasClean: Boolean(event && event.wasClean),
        });
      };
    }

    function send(data) {
      if (state === 2 || state === 3) throw new Error('WebSocket is already in CLOSING or CLOSED state');
      var size = 0;
      if (typeof data === 'string') size = data.length;
      else if (data && typeof data.byteLength === 'number') size = data.byteLength;
      else if (data && typeof data.size === 'number') size = data.size;
      queuedBuffered += size;

      // Copy the bytes now. Eaglercraft's WASM client reuses its packet buffer
      // as soon as send() returns, so copying later in the promise chain can
      // send the next packet's bytes instead of this one.
      var prepared = null;
      var prepareError = null;
      var prepareDone = false;
      var finishPrepare = null;
      pxPrepareOutgoing(data, function (error, item) {
        prepareDone = true;
        prepareError = error || null;
        prepared = item || null;
        if (finishPrepare) {
          var done = finishPrepare;
          finishPrepare = null;
          done();
        }
      });
      var waitPrepare = prepareDone
        ? null
        : new Promise(function (resolve) {
            finishPrepare = resolve;
          });

      prepareChain = prepareChain
        .then(function () {
          var deliver = function () {
            if (prepareError || !prepared) {
              queuedBuffered -= size;
              if (queuedBuffered < 0) queuedBuffered = 0;
              return;
            }
            var item = prepared;
            item.size = size;
            item.nativeData = typeof data === 'string' ? data : item.payload.buffer;
            if (state === 0 || (pipeStarted && !pipeOpened && !activeNative)) {
              sendQueue.push(item);
            } else if (state === 1 && activeNative) {
              try {
                activeNative.send(item.nativeData);
              } catch (sendError) {
                callHandlers('error', {
                  message: sendError && sendError.message ? sendError.message : 'send failed',
                });
              }
              queuedBuffered -= size;
              if (queuedBuffered < 0) queuedBuffered = 0;
            } else if (state === 1 && pipe && pipeOpened) {
              sendPipePrepared(item);
            } else {
              queuedBuffered -= size;
              if (queuedBuffered < 0) queuedBuffered = 0;
            }
          };
          return waitPrepare ? waitPrepare.then(deliver) : deliver();
        })
        .catch(function () {});
    }