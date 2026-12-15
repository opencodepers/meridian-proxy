        payload[1] = closeCode & 255;
        payload.set(reasonBytes, 2);
        if (pipeOpened) {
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
              finishLocalClose(closeCode, closeReason);
            });
        } else {
          current.close().then(function () {
            finishLocalClose(closeCode, closeReason);
          });
        }
        return;
      }
      finishLocalClose(closeCode, closeReason);
    }

    self.send = send;
    self.close = close;

    try {
      if (NativeWebSocket && NativeWebSocket.prototype) {
        Object.setPrototypeOf(self, NativeWebSocket.prototype);
      }
    } catch (error) {
      /* ignore */
    }

    var wanted = pxRequestedTransport();
    if (wanted === 'pipe') startPipe(false);
    else if (wanted === 'poll') startPipe(true);
    else if (typeof NativeWebSocket !== 'function') startPipe(false);
    else tryNative();

    return self;
  }

  function PipeWebSocket(url, protocols) {
    return pxCreatePipeWebSocket(url, protocols);
  }

  if (NativeWebSocket && NativeWebSocket.prototype) PipeWebSocket.prototype = NativeWebSocket.prototype;
  ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (key, index) {
    try {
      PipeWebSocket[key] = NativeWebSocket && NativeWebSocket[key] !== undefined ? NativeWebSocket[key] : index;
    } catch (error) {
      /* ignore */
    }
  });

  window.WebSocket = PipeWebSocket;
  window.__PX_WS_TRANSPORT_KEY__ = PX_TRANSPORT_KEY;¬à⁄[ô›Àó◊‘——U’êSî‘‘ï◊»Hô\]Y\›Yò[ú‹‹ù¬üJJ
N¬Ç