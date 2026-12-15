  function pxEncodeWsFrame(opcode, payload, masked) {
    var len = payload ? payload.length : 0;
    var headerLen = 2;
    if (len >= 65536) headerLen = 10;
    else if (len >= 126) headerLen = 4;
    var maskLen = masked ? 4 : 0;
    var frame = new Uint8Array(headerLen + maskLen + len);
    frame[0] = 0x80 | (opcode & 15);
    var off = 2;
    if (len < 126) {
      frame[1] = len;
    } else if (len < 65536) {
      frame[1] = 126;
      frame[2] = (len >> 8) & 255;
      frame[3] = len & 255;
      off = 4;
    } else {
      frame[1] = 127;
      var lo = len >>> 0;
      var hi = Math.floor(len / 4294967296);
      frame[2] = Math.floor(hi / 16777216) & 255;
      frame[3] = Math.floor(hi / 65536) & 255;
      frame[4] = Math.floor(hi / 256) & 255;
      frame[5] = hi & 255;
      frame[6] = (lo >>> 24) & 255;
      frame[7] = (lo >>> 16) & 255;
      frame[8] = (lo >>> 8) & 255;
      frame[9] = lo & 255;
      off = 10;
    }
    if (masked) {
      frame[1] |= 0x80;
      var mask = pxRandomBytes(4);
      frame[off] = mask[0];
      frame[off + 1] = mask[1];
      frame[off + 2] = mask[2];
      frame[off + 3] = mask[3];
      off += 4;
      for (var i = 0; i < len; i += 1) frame[off + i] = payload[i] ^ mask[i & 3];
    } else if (len > 0) {
      frame.set(payload, off);
    }
    return frame;
  }

  function pxCreateWsParser(onFrame) {
    var buf = new Uint8Array(0);
    return {
      push: function (chunk) {
        if (!chunk || chunk.length === 0) return;
        buf = pxConcatBytes(buf, chunk);
        while (buf.length >= 2) {
          var b0 = buf[0];
          var b1 = buf[1];
          var fin = (b0 & 0x80) !== 0;
          var opcode = b0 & 0x0f;
          var masked = (b1 & 0x80) !== 0;
          var len = b1 & 0x7f;
          var off = 2;
          if (len === 126) {
            if (buf.length < 4) return;
            len = (buf[2] << 8) | buf[3];
            off = 4;
          } else if (len === 127) {
            if (buf.length < 10) return;
            var hi = ((buf[2] << 24) | (buf[3] << 16) | (buf[4] << 8) | buf[5]) >>> 0;
            var lo = ((buf[6] << 24) | (buf[7] << 16) | (buf[8] << 8) | buf[9]) >>> 0;
            len = hi * 4294967296 + lo;
            off = 10;
            if (len > 64 * 1024 * 1024) {
              buf = new Uint8Array(0);
              return;
            }
          }
          var maskKey = null;
          if (masked) {
            if (buf.length < off + 4) return;
            maskKey = buf.subarray(off, off + 4);
            off += 4;
          }
          if (buf.length < off + len) return;
          var payload = buf.slice(off, off + len);
          if (masked) {
            for (var i = 0; i < len; i += 1) payload[i] ^= maskKey[i & 3];
          }
          buf = buf.slice(off + len);
          try {
            onFrame(fin, opcode, payload);
          } catch (error) {
            /* keep the parser alive; the channel error handler reports it */
          }
        }
      },
    };
  }

