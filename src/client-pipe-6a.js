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
