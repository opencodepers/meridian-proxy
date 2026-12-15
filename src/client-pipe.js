  // --- WebSocket-compatible socket with HTTPS pipe fallback ------------------
  var PX_TRANSPORT_KEY = '__px_ws_transport';

  function pxReadStoredTransport() {
    try {
      var stored = window.localStorage && window.localStorage.getItem(PX_TRANSPORT_KEY);
      if (stored === 'pipe' || stored === 'poll') return 'pipe';
      if (stored === 'socket') return 'socket';
    } catch (error) {
      /* storage may be blocked */
    }
    return null;
  }

  function pxRememberTransport(mode) {
    try {
      if (window.localStorage) window.localStorage.setItem(PX_TRANSPORT_KEY, mode === 'socket' ? 'socket' : 'pipe');
    } catch (error) {
      /* ignore blocked storage */
    }
    try {
      window.__PX_LAST_TRANSPORT__ = mode === 'socket' ? 'socket' : 'pipe';
    } catch (error) {
      /* ignore */
    }
  }

  function pxRequestedTransport() {
    try {
      var override = window.__PX_TRANSPORT__;
      if (typeof override === 'string') {
        var lower = override.toLowerCase();
        if (lower === 'pipe' || lower === 'poll' || lower === 'socket') return lower;
      }
    } catch (error) {
      /* ignore */
    }
    var search = '';
    try {
      search = String(location.search || '');
    } catch (error) {
      search = '';
    }
    if (/[?&](?:__px_pipe|px_pipe)=1(?:&|$)/i.test(search)) return 'pipe';
    var match = /[?&](?:__px_transport|px_transport)=(pipe|poll|socket)(?:&|$)/i.exec(search);
    if (match) return match[1].toLowerCase();
    var stored = pxReadStoredTransport();
    if (stored === 'pipe') return 'pipe';
    if (stored === 'socket') return 'socket';
    return 'socket';
  }

  function pxParseSocketTarget(raw) {
    var text = raw === null || raw === undefined ? '' : String(raw).trim();
    if (!text) return null;
    var url;
    if (/^wss?:\/\//i.test(text)) {
      url = new URL(text);
    } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
      return null;
    } else {
      var match = /^([^/?#]+)([\s\S]*)$/.exec(text);
      if (!match || !match[1]) return null;
      var hostPart = match[1];
      var rest = match[2] || '';
      if (!rest) rest = '/';
      else if (rest.charAt(0) === '?' || rest.charAt(0) === '#') rest = '/' + rest;
      var scheme = /:80$/.test(hostPart) ? 'ws' : 'wss';
      if (!hasPort(hostPart)) hostPart += scheme === 'wss' ? ':443' : ':80';
      url = new URL(scheme + '://' + hostPart + rest);
    }
    if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return null;
    var secure = url.protocol === 'wss:';
    var hostWithPort = url.host;
    if (!url.port) hostWithPort += ':' + (secure ? 443 : 80);
    var pathname = url.pathname || '/';
    return {
      secure: secure,
      hostWithPort: hostWithPort,
      path: pathname + (url.search || ''),
      pipeBase: '/__p/pipe/' + hostWithPort + pathname,
    };
  }

  function pxPrepareOutgoing(data, callback) {
    if (typeof data === 'string') {
      var encoded = pxUtf8Encode(data);
      callback(null, { opcode: 1, payload: encoded, size: data.length });
      return;
    }
    if (typeof Blob !== 'undefined' && data instanceof Blob) {
      if (typeof data.arrayBuffer === 'function') {
        data
          .arrayBuffer()
          .then(function (buffer) {
            callback(null, { opcode: 2, payload: pxToUint8(buffer), size: data.size || buffer.byteLength });
          })
          .catch(function (error) {
            callback(error || new Error('blob read failed'));
          });
        return;
      }
      if (typeof FileReader === 'function') {
        var reader = new FileReader();
        reader.onload = function () {
          callback(null, { opcode: 2, payload: pxToUint8(reader.result), size: data.size || 0 });
        };
        reader.onerror = function () {
          callback(new Error('blob read failed'));
        };
        reader.readAsArrayBuffer(data);
        return;
      }
    }
    try {
      var bytes = pxToUint8(data);
      callback(null, { opcode: 2, payload: bytes, size: bytes.length });
    } catch (error) {
      callback(error || new Error('unsupported data'));
    }
  }

