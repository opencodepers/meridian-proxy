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
