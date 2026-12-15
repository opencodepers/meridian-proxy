        flushPreOpen();
        callHandlers('open', {});
        if (rest.length > 0) wsParser.push(rest);
        return;
      }
      wsParser.push(bytes);
    }

    function remoteClosed(code, reason, wasClean) {
      if (state === 3) return;
      if (pipe) {
        var current = pipe;
        pipe = null;
        try {
          current.stop();
        } catch (error) {
          /* ignore */
        }
      }
      setState(3);
      queuedBuffered = 0;
      sendQueue = [];
      callHandlers('close', {
        code: code || 1000,
        reason: reason || '',
        wasClean: wasClean !== false,
      });
    }

    function pipeFailed(detail) {
      if (state === 3) return;
      var wasConnecting = state === 0;
      if (pipe) {
        var current = pipe;
        pipe = null;
        try {
          current.stop();
        } catch (error) {
          /* ignore */
        }
      }
      if (activeNative) {
        var native = activeNative;
        activeNative = null;
        try {
          native.close();
        } catch (error) {
          /* ignore */
        }
      }
      setState(3);
      queuedBuffered = 0;
      sendQueue = [];
      if (wasConnecting) callHandlers('error', { message: detail || 'pipe_failed' });
      callHandlers('close', {
        code: 1006,
        reason: detail || 'pipe_failed',
        wasClean: false,
      });
    }

    function handlePipeClose(info) {
      if (state === 3) return;
      if (pipe) {
        var current = pipe;
        pipe = null;
        try {
          current.stop();
        } catch (error) {
          /* ignore */
        }
      }
      setState(3);
      queuedBuffered = 0;
      sendQueue = [];
      callHandlers('close', {
        code: info && info.code ? info.code : 1000,
        reason: info && info.reason ? String(info.reason) : '',
        wasClean: true,
      });
    }

    function startPipe(preferPoll) {
      if (pipeStarted || closeRequested || state === 3) return;
      pipeStarted = true;
      if (!target) {
        pipeFailed('bad_socket_address');
        return;
      }
      setState(0);
      var current = pxCreatePipeSession(
        target,
        {
          onData: handlePipeData,
          onClose: handlePipeClose,
          onError: pipeFailed,
        },
        { poll: preferPoll }
      );
      pipe = current;
      current
        .start()
        .then(function () {
          if (state === 3 || current !== pipe) return;
          var handshake = pxBuildWsHandshake(target);
          current.sendBytes(handshake.bytes).catch(function (error) {
            if (current === pipe) pipeFailed(error && error.message ? error.message : 'pipe_send_failed');
          });
        })
        .catch(function (error) {
          if (current === pipe) pipeFailed(error && error.message ? error.message : 'pipe_open_failed');
        });
    }

    function switchToPipe() {
      if (fallbackStarted || closeRequested) return;
      fallbackStarted = true;
      var ws = activeNative;
      activeNative = null;
      if (ws) {
        try {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          ws.close();
        } catch (error) {
          /* ignore */
        }
      }
      startPipe(false);
    }

    function tryNative() {
      var ws;
      try {
        ws = protocols === undefined ? new NativeWebSocket(proxyUrl) : new NativeWebSocket(proxyUrl, protocols);
      } catch (error) {
        startPipe(false);
        return;
