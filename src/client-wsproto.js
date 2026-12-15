  // --- WebSocket protocol over the HTTPS pipe --------------------------------
  var WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
  var WS_B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

  function pxRandomBytes(n) {
    var out = new Uint8Array(n);
    try {
      var cryptoObj = window.crypto || window.msCrypto;
      if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
        cryptoObj.getRandomValues(out);
        return out;
      }
    } catch (error) {
      /* use the fallback below */
    }
    for (var i = 0; i < n; i += 1) out[i] = Math.floor(Math.random() * 256);
    return out;
  }

  function pxBase64(bytes) {
    if (typeof btoa === 'function') {
      var raw = '';
      for (var i = 0; i < bytes.length; i += 1) raw += String.fromCharCode(bytes[i]);
      return btoa(raw);
    }
    var out = '';
    for (var j = 0; j < bytes.length; j += 3) {
      var a = bytes[j];
      var b = j + 1 < bytes.length ? bytes[j + 1] : 0;
      var c = j + 2 < bytes.length ? bytes[j + 2] : 0;
      out += WS_B64.charAt(a >> 2);
      out += WS_B64.charAt(((a & 3) << 4) | (b >> 4));
      out += j + 1 < bytes.length ? WS_B64.charAt(((b & 15) << 2) | (c >> 6)) : '=';
      out += j + 2 < bytes.length ? WS_B64.charAt(c & 63) : '=';
    }
    return out;
  }

  function pxUtf8Encode(text) {
    if (typeof TextEncoder === 'function') return new TextEncoder().encode(String(text));
    var encoded = unescape(encodeURIComponent(String(text)));
    var out = new Uint8Array(encoded.length);
    for (var i = 0; i < encoded.length; i += 1) out[i] = encoded.charCodeAt(i);
    return out;
  }

  function pxUtf8Decode(bytes) {
    var view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    if (typeof TextDecoder === 'function') return new TextDecoder('utf-8').decode(view);
    var raw = '';
    for (var i = 0; i < view.length; i += 1) raw += String.fromCharCode(view[i]);
    try {
      return decodeURIComponent(escape(raw));
    } catch (error) {
      return raw;
    }
  }

  function pxToUint8(data) {
    if (data instanceof Uint8Array) return new Uint8Array(data);
    if (typeof ArrayBuffer !== 'undefined' && data instanceof ArrayBuffer) return new Uint8Array(data.slice(0));
    if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(data)) {
      return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
    }
    return new Uint8Array(0);
  }

  function pxConcatBytes(a, b) {
    if (!a || a.length === 0) return b;
    if (!b || b.length === 0) return a;
    var out = new Uint8Array(a.length + b.length);
    out.set(a, 0);
    out.set(b, a.length);
    return out;
  }

  function pxBuildWsHandshake(target) {
    var key = pxBase64(pxRandomBytes(16));
    var origin = (target.secure ? 'https://' : 'http://') + target.hostWithPort;
    var path = target.path || '/';
    if (path.charAt(0) !== '/') path = '/' + path;
    var text =
      'GET ' +
      path +
      ' HTTP/1.1\r\n' +
      'Host: ' +
      target.hostWithPort +
      '\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      'Sec-WebSocket-Key: ' +
      key +
      '\r\n' +
      'Sec-WebSocket-Version: 13\r\n' +
      'Origin: ' +
      origin +
      '\r\n\r\n';
    return { bytes: pxUtf8Encode(text), key: key };
  }

