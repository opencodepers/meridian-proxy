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
      prepareChain = prepareChain
        .then(function () {
          return new Promise(function (resolve) {
            pxPrepareOutgoing(data, function (error, item) {
              if (error || !item) {
                queuedBuffered -= size;
                if (queuedBuffered < 0) queuedBuffered = 0;
                resolve();
                return;
              }
              item.size = size;
              item.nativeData = data;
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
              resolve();
            });
          });
        })
        .catch(function () {});
    }

    function finishLocalClose(code, reason) {
      if (state === 3) return;
      setState(3);
      queuedBuffered = 0;
      sendQueue = [];
      callHandlers('close', { code: code || 1000, reason: reason || '', wasClean: true });
    }

    function close(code, reason) {
      if (state >= 2) return;
      closeRequested = true;
      var closeCode = typeof code === 'number' ? code : 1000;
      var closeReason = reason === undefined || reason === null ? '' : String(reason);
      if (state === 0) {
        if (activeNative) {
          var native = activeNative;
          activeNative = null;
          try {
            native.onopen = null;
            native.onmessage = null;
            native.onerror = null;
            native.onclose = null;
            native.close();
          } catch (error) {
            /* ignore */
          }
        }
        if (pipe) {
          var connectingPipe = pipe;
          pipe = null;
          connectingPipe.close().then(function () {
            finishLocalClose(closeCode, closeReason);
          });
          return;
        }
        finishLocalClose(closeCode, closeReason);
        return;
      }
      setState(2);
      if (activeNative) {
        try {
          activeNative.close(closeCode, closeReason);
        } catch (error) {
          finishLocalClose(closeCode, closeReason);
        }
        return;
      }
      if (pipe) {
        var current = pipe;
        pipe = null;
        var reasonBytes = pxUtf8Encode(closeReason);
        var payload = new Uint8Array(2 + reasonBytes.length);
        payload[0] = (closeCode >> 8) & 255;
