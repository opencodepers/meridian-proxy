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
