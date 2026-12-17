  function pxCreatePipeWebSocket(input, protocols) {
    var original = input === null || input === undefined ? '' : String(input);
    var proxyUrl = rewriteSocket(original);
    var target = null;
    try {
      target = pxParseSocketTarget(original);
    } catch (error) {
      target = null;
    }

    var self = {};
    var listeners = { open: [], message: [], error: [], close: [] };
    var state = 0;
    var binaryType = 'blob';
    var activeNative = null;
    var nativeOpened = false;
    var pipe = null;
    var pipeStarted = false;
    var pipeOpened = false;
    var fallbackStarted = false;
    var closeRequested = false;
    var queuedBuffered = 0;
    var sendQueue = [];
    var prepareChain = Promise.resolve();
    var httpBuf = new Uint8Array(0);
    var frag = null;

    self.url = proxyUrl;
    self.protocol = '';
    self.extensions = '';
    self.readyState = 0;
    self.onopen = null;
    self.onmessage = null;
    self.onerror = null;
    self.onclose = null;

    try {
      Object.defineProperty(self, 'binaryType', {
        configurable: true,
        enumerable: true,
        get: function () {
          return binaryType;
        },
        set: function (value) {
          binaryType = value === 'arraybuffer' ? 'arraybuffer' : 'blob';
          if (activeNative) {
            try {
              activeNative.binaryType = binaryType;
            } catch (error) {
              /* ignore */
            }
          }
        },
      });
      Object.defineProperty(self, 'bufferedAmount', {
        configurable: true,
        enumerable: true,
        get: function () {
          var nativeAmount =
            activeNative && typeof activeNative.bufferedAmount === 'number' ? activeNative.bufferedAmount : 0;
          return nativeAmount + queuedBuffered;
        },
      });
    } catch (error) {
      /* older engines keep simple fields */
    }

    function setState(next) {
      state = next;
      try {
        self.readyState = next;
      } catch (error) {
        /* ignore */
      }
    }

    function callHandlers(type, event) {
      event.type = type;
      event.target = self;
      event.currentTarget = self;
      var handler = self['on' + type];
      if (typeof handler === 'function') {
        try {
          handler.call(self, event);
        } catch (error) {
          setTimeout(function () {
            throw error;
          }, 0);
        }
      }
      var list = listeners[type] || [];
      var copy = list.slice();
      for (var i = 0; i < copy.length; i += 1) {
        var listener = copy[i];
        try {
          if (typeof listener === 'function') listener.call(self, event);
          else if (listener && typeof listener.handleEvent === 'function') listener.handleEvent(event);
        } catch (error) {
          setTimeout(function () {
            throw error;
          }, 0);
        }
      }
    }

    self.addEventListener = function (type, fn) {
      if (typeof fn !== 'function' && !(fn && typeof fn.handleEvent === 'function')) return;
      if (!listeners[type]) listeners[type] = [];
      if (listeners[type].indexOf(fn) === -1) listeners[type].push(fn);
    };

    self.removeEventListener = function (type, fn) {
      var list = listeners[type];
      if (!list) return;
      var index = list.indexOf(fn);
      if (index !== -1) list.splice(index, 1);
    };

    self.dispatchEvent = function (event) {
      if (!event || !event.type) return true;
      callHandlers(event.type, event);
      return true;
    };

    function flushPreOpen() {
      var items = sendQueue;
      sendQueue = [];
      for (var i = 0; i < items.length; i += 1) {
        var item = items[i];
        if (state === 3) {
          queuedBuffered -= item.size;
          continue;
        }
        if (activeNative && state === 1) {
          try {
            activeNative.send(item.nativeData);
          } catch (error) {
            queuedBuffered -= item.size;
            callHandlers('error', { message: error && error.message ? error.message : 'send failed' });
            continue;
