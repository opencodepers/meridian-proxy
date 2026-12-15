  // --- fetch -----------------------------------------------------------------
  var nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function (input, init) {
      try {
        if (typeof input === 'string') input = rewrite(input);
        else if (input instanceof URL) input = rewrite(String(input));
        else if (input && typeof input === 'object' && typeof input.url === 'string') {
          var rewritten = rewrite(input.url);
          if (rewritten !== input.url) input = new Request(rewritten, input);
        }
      } catch (error) {
        /* keep the original request */
      }
      return nativeFetch.call(this, input, init);
    };
  }

  // --- XMLHttpRequest --------------------------------------------------------
  var nativeOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url) {
    var args = Array.prototype.slice.call(arguments);
    try {
      if (typeof url === 'string') args[1] = rewrite(url);
    } catch (error) {
      /* keep the original request */
    }
    return nativeOpen.apply(this, args);
  };

  // --- WebSocket -------------------------------------------------------------
  var NativeWebSocket = window.WebSocket;
  if (typeof NativeWebSocket === 'function') {
    var ProxiedWebSocket = function (url, protocols) {
      var target = rewriteSocket(url);
      if (protocols === undefined) return new NativeWebSocket(target);
      return new NativeWebSocket(target, protocols);
    };
    ProxiedWebSocket.prototype = NativeWebSocket.prototype;
    ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (key) {
      try {
        ProxiedWebSocket[key] = NativeWebSocket[key];
      } catch (error) {
        /* ignore */
      }
    });
    window.WebSocket = ProxiedWebSocket;
  }

  // --- EventSource -----------------------------------------------------------
  var NativeEventSource = window.EventSource;
  if (typeof NativeEventSource === 'function') {
    window.EventSource = function (url, init) {
      return new NativeEventSource(rewrite(String(url)), init);
    };
    window.EventSource.prototype = NativeEventSource.prototype;
    ['CONNECTING', 'OPEN', 'CLOSED'].forEach(function (key) {
      window.EventSource[key] = NativeEventSource[key];
    });
  }

  // --- sendBeacon ------------------------------------------------------------
  if (navigator.sendBeacon) {
    var nativeBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = function (url, data) {
      return nativeBeacon(rewrite(String(url)), data);
    };
  }

  // --- Workers ---------------------------------------------------------------
  ['Worker', 'SharedWorker'].forEach(function (name) {
    var Native = window[name];
    if (typeof Native !== 'function') return;
    window[name] = function (url) {
      var args = Array.prototype.slice.call(arguments);
      args[0] = rewrite(String(url));
      return new (Function.prototype.bind.apply(Native, [null].concat(args)))();
    };
    window[name].prototype = Native.prototype;
  });

