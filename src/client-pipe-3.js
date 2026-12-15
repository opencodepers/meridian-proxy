          }
          queuedBuffered -= item.size;
        } else if (pipe && pipeOpened) {
          sendPipePrepared(item);
        } else {
          sendQueue.push(item);
        }
      }
      if (queuedBuffered < 0) queuedBuffered = 0;
    }

    function sendPipePrepared(item) {
      if (!pipe || state === 3) {
        queuedBuffered -= item.size;
        return;
      }
      var current = pipe;
      var frame = pxEncodeWsFrame(item.opcode, item.payload, true);
      current.sendBytes(frame).then(
        function () {
          queuedBuffered -= item.size;
          if (queuedBuffered < 0) queuedBuffered = 0;
        },
        function (error) {
          queuedBuffered -= item.size;
          if (queuedBuffered < 0) queuedBuffered = 0;
          if (current === pipe) pipeFailed(error && error.message ? error.message : 'pipe_send_failed');
        }
      );
    }

    function sendPipeControl(opcode, payload) {
      if (!pipe || state === 3) return;
      var current = pipe;
      current
        .sendBytes(pxEncodeWsFrame(opcode, payload || new Uint8Array(0), true))
        .catch(function (error) {
          if (current === pipe) pipeFailed(error && error.message ? error.message : 'pipe_send_failed');
        });
    }

    function deliverMessage(opcode, payload) {
      var data;
      if (opcode === 1) {
        data = pxUtf8Decode(payload);
      } else if (binaryType === 'arraybuffer' || typeof Blob !== 'function') {
        data = payload.buffer.slice(payload.byteOffset, payload.byteOffset + payload.byteLength);
      } else {
        data = new Blob([payload]);
      }
      callHandlers('message', { data: data, origin: '', lastEventId: '', ports: [] });
    }

    function handleFrame(fin, opcode, payload) {
      if (state === 3) return;
      if (opcode === 8) {
        var code = 1000;
        var reason = '';
        if (payload.length >= 2) {
          code = (payload[0] << 8) | payload[1];
          if (payload.length > 2) reason = pxUtf8Decode(payload.subarray(2));
        }
        if (pipe) {
          var current = pipe;
          pipe = null;
          current
            .sendBytes(pxEncodeWsFrame(8, payload, true))
            .then(
              function () {
                return current.close();
              },
              function () {
                return current.close();
              }
            )
            .then(function () {
              remoteClosed(code, reason, true);
            });
        } else {
          remoteClosed(code, reason, true);
        }
        return;
      }
      if (opcode === 9) {
        sendPipeControl(10, payload);
        return;
      }
      if (opcode === 10) return;
      if (opcode === 1 || opcode === 2) {
        if (fin) deliverMessage(opcode, payload);
        else frag = { opcode: opcode, parts: [payload], size: payload.length };
        return;
      }
      if (opcode === 0 && frag) {
        frag.parts.push(payload);
        frag.size += payload.length;
        if (fin) {
          var all = new Uint8Array(frag.size);
          var offset = 0;
          for (var i = 0; i < frag.parts.length; i += 1) {
            all.set(frag.parts[i], offset);
            offset += frag.parts[i].length;
          }
          var op = frag.opcode;
          frag = null;
          deliverMessage(op, all);
        }
      }
    }

    var wsParser = pxCreateWsParser(handleFrame);

    function headerEndAt(bytes) {
      for (var i = 0; i + 3 < bytes.length; i += 1) {
        if (bytes[i] === 13 && bytes[i + 1] === 10 && bytes[i + 2] === 13 && bytes[i + 3] === 10) return i;
      }
      return -1;
    }

    function handlePipeData(bytes) {
      if (state === 3 || !bytes || bytes.length === 0) return;
      if (!pipeOpened) {
        httpBuf = pxConcatBytes(httpBuf, bytes);
        var at = headerEndAt(httpBuf);
        if (at === -1) {
          if (httpBuf.length > 64 * 1024) pipeFailed('upgrade_header_too_large');
          return;
        }
        var headerText = pxUtf8Decode(httpBuf.slice(0, at));
        var rest = httpBuf.slice(at + 4);
        httpBuf = new Uint8Array(0);
        var lines = headerText.split('\r\n');
        var statusParts = (lines[0] || '').split(' ');
        if (statusParts[1] !== '101') {
          pipeFailed('upgrade_status_' + (statusParts[1] || 'unknown'));
          return;
        }
        pipeOpened = true;
        pxRememberTransport('pipe');
        setState(1);
