/* Meridian Proxy client hook. Injected into every proxied HTML page. */
(function () {
  'use strict';

  if (window.__PX_CLIENT__) return;
  window.__PX_CLIENT__ = true;

  var PREFIX = '/p/';
  var SKIP = /^(?:#|data:|blob:|javascript:|mailto:|tel:|sms:|about:|magnet:|file:|chrome-extension:)/i;
  var URL_ATTRS = ['href', 'src', 'action', 'formaction', 'poster', 'data-src', 'data-href', 'data-poster', 'xlink:href'];
  var nativeSetAttribute = Element.prototype.setAttribute;

  function isProxied(value) {
    return value.indexOf('/p/') === 0 || value.indexOf('/__p/') === 0;
  }

  // The site behind the proxy. A root-relative path or an URL built from
  // location.origin belongs to that site, not to the proxy host.
  var SITE = (function () {
    try {
      if (window.__PX__ && window.__PX__.site) return window.__PX__.site;
      var fromPath = /^\/p\/(https?|wss?)\/([^/?#]+)/.exec(location.pathname);
      if (fromPath) return { scheme: fromPath[1], host: fromPath[2] };
      if (window.__PX__ && window.__PX__.page) {
        var page = new URL(window.__PX__.page);
        return { scheme: page.protocol.slice(0, -1), host: page.host };
      }
    } catch (error) {
      /* no site info */
    }
    return null;
  })();

  function proxyPath(url) {
    return PREFIX + url.protocol.slice(0, -1) + '/' + url.host + (url.pathname || '/') + (url.search || '');
  }

  function socketProxyPath(url) {
    var host = url.host;
    if (!url.port) host += url.protocol === 'wss:' ? ':443' : ':80';
    return PREFIX + url.protocol.slice(0, -1) + '/' + host + (url.pathname || '/') + (url.search || '');
  }

  function hasPort(hostPart) {
    return /^\[[^\]]+\]:\d+$/.test(hostPart) || /^[^:]+:\d+$/.test(hostPart);
  }

  function sitePath(pathAndQuery, scheme) {
    if (!SITE) return null;
    return PREFIX + (scheme || SITE.scheme) + '/' + SITE.host + pathAndQuery;
  }

  function socketBase() {
    return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host;
  }

  /**
   * Every socket a page opens goes through the proxy, to any host and port.
   * Eaglercraft-type clients take a server address from the player, and some
   * build it from a bare host name with no scheme. A bare name means wss,
   * or ws when the port is 80. The outer scheme is always the proxy's own.
   */
  function rewriteSocket(value) {
    var text = value === null || value === undefined ? '' : String(value).trim();
    if (!text) return text;
    if (isProxied(text)) return text;
    if (/^wss?:\/\//i.test(text)) {
      try {
        return socketBase() + socketProxyPath(new URL(text));
      } catch (error) {
        return text;
      }
    }
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return text;
    var match = /^([^/?#]+)([\s\S]*)$/.exec(text);
    if (!match || !match[1]) return text;
    var hostPart = match[1];
    var rest = match[2] || '';
    if (!rest) rest = '/';
    else if (rest.charAt(0) === '?' || rest.charAt(0) === '#') rest = '/' + rest;
    var scheme = /:80$/.test(hostPart) ? 'ws' : 'wss';
    if (!hasPort(hostPart)) hostPart += scheme === 'wss' ? ':443' : ':80';
    return socketBase() + PREFIX + scheme + '/' + hostPart + rest;
  }

  function rewrite(value) {
    if (typeof value !== 'string' || !value) return value;
    if (SKIP.test(value)) return value;
    if (isProxied(value)) return value;

    try {
      if (value.indexOf('//') === 0) {
        var netloc = new URL(location.protocol + value);
        if (SITE && netloc.host === location.host) return sitePath(netloc.pathname + netloc.search);
        return proxyPath(netloc);
      }
      if (value.charAt(0) === '/') {
        return sitePath(value) || proxyPath(new URL(location.origin + value));
      }
      if (!/^[a-z][a-z0-9+.-]*:/i.test(value)) return value;

      var url = new URL(value);
      var protocol = url.protocol;
      if (protocol !== 'http:' && protocol !== 'https:' && protocol !== 'ws:' && protocol !== 'wss:') return value;

      var isSocket = protocol === 'ws:' || protocol === 'wss:';
      if (url.host === location.host) {
        if (isProxied(url.pathname)) return value;
        if (SITE) {
          var socketScheme = SITE.scheme === 'https' ? 'wss' : 'ws';
          var mapped = sitePath(url.pathname + url.search, isSocket ? socketScheme : SITE.scheme);
          return isSocket ? socketBase() + mapped : mapped;
        }
      }
      if (isSocket) return socketBase() + socketProxyPath(url);
      return proxyPath(url);
    } catch (error) {
      return value;
    }
  }

  function rewriteSrcset(value) {
    if (typeof value !== 'string' || !value) return value;
    return value
      .split(',')
      .map(function (part) {
        var match = /^(\s*)(\S+)([\s\S]*)$/.exec(part);
        if (!match) return part;
        var next = rewrite(match[2]);
        return next === match[2] ? part : match[1] + next + match[3];
      })
      .join(',');
  }

  function rewriteCssText(value) {
    if (typeof value !== 'string' || value.indexOf('url(') === -1) return value;
    return value.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi, function (whole, quote, url) {
      var next = rewrite(url);
      return next === url ? whole : 'url(' + quote + next + quote + ')';
    });
  }

  function rewriteStyleNode(node) {
    if (!node || node.nodeType !== 1 || node.tagName !== 'STYLE') return;
    var text = node.textContent || '';
    if (text.indexOf('url(') === -1) return;
    var next = rewriteCssText(text);
    if (next !== text) node.textContent = next;
  }

  function rewriteAttribute(element, name) {
    if (!element.hasAttribute(name)) return;
    var current = element.getAttribute(name);
    var next;
    if (name === 'srcset' || name === 'imagesrcset') next = rewriteSrcset(current);
    else if (name === 'style') next = rewriteCssText(current);
    else next = rewrite(current);
    if (next !== current) nativeSetAttribute.call(element, name, next);
  }

  function fixElement(element) {
    if (!element || element.nodeType !== 1) return;
    if (element.tagName === 'STYLE') {
      rewriteStyleNode(element);
      return;
    }
    for (var i = 0; i < URL_ATTRS.length; i += 1) rewriteAttribute(element, URL_ATTRS[i]);
    rewriteAttribute(element, 'srcset');
    if (!element.querySelectorAll) return;
    var children = element.querySelectorAll('[src],[href],[srcset],[poster],[action],[data-src],[data-href],[style]');
    for (var j = 0; j < children.length; j += 1) {
      for (var k = 0; k < URL_ATTRS.length; k += 1) rewriteAttribute(children[j], URL_ATTRS[k]);
      rewriteAttribute(children[j], 'srcset');
      rewriteAttribute(children[j], 'style');
    }
  }

  // --- fetch -----------------------------------------------------------------
  var nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function (input, init) {
      try {
        if (typeof input === 'string')r input = rewrite(input);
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

  // --- XMLHttpRequest ---------------------------------------------------------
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

  // --- WebSocket --------------------------------------------------------------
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

  // --- element attributes ----------------------------------------------------
  Element.prototype.setAttribute = function (name, value) {
    try {
      var lower = String(name).toLowerCase();
      if (typeof value === 'string') {
        if (URL_ATTRS.indexOf(lower) !== -1) value = rewrite(value);
        else if (lower === 'srcset' || lower === 'imagesrcset') value = rewriteSrcset(value);
        else if (lower === 'style') value = rewriteCssText(value);
      }
    } catch (error) {
      /* keep the original value */
    }
    return nativeSetAttribute.call(this, name, value);
  };

  function patchProperty(constructor, property, convert) {
    if (!constructor || !constructor.prototype) return;
    var descriptor = Object.getOwnPropertyDescriptor(constructor.prototype, property);
    if (!descriptor || !descriptor.set) return;
    try {
      Object.defineProperty(constructor.prototype, property, {
        configurable: true,
        enumerable: descriptor.enumerable,
        get: descriptor.get,
        set: function (value) {
          descriptor.set.call(this, convert(value));
        },
      });
    } catch (error) {
      /* ignore */
    }
  }

  patchProperty(window.HTMLScriptElement, 'src', rewrite);
  patchProperty(window.HTMLImageElement, 'src', rewrite);
  patchProperty(window.HTMLImageElement, 'srcset', rewriteSrcset);
  patchProperty(window.HTMLIFrameElement, 'src', rewrite);
  patchProperty(window.HTMLMediaElement, 'src', rewrite);
  patchProperty(window.HTMLMediaElement, 'poster', rewrite);
  patchProperty(window.HTMLSourceElement, 'src', rewrite);
  patchProperty(window.HTMLLinkElement, 'href', rewrite);
  patchProperty(window.HTMLAnchorElement, 'href', rewrite);
  patchProperty(window.HTMLFormElement, 'action', rewrite);

  // --- stylesheet injection (CSS in JS) --------------------------------------
  if (window.CSSStyleSheet) {
    var nativeInsertRule = CSSStyleSheet.prototype.insertRule;
    if (typeof nativeInsertRule === 'function') {
      CSSStyleSheet.prototype.insertRule = function (rule, index) {
        try {
          rule = rewriteCssText(String(rule));
        } catch (error) {
          /* keep the original rule */
        }
        return index === undefined ? nativeInsertRule.call(this, rule) : nativeInsertRule.call(this, rule, index);
      };
    }
    var nativeReplaceSync = CSSStyleSheet.prototype.replaceSync;
    if (typeof nativeReplaceSync === 'function') {
      CSSStyleSheet.prototype.replaceSync = function (text) {
        try {
          text = rewriteCssText(String(text));
        } catch (error) {
          /* keep the original text */
        }
        return nativeReplaceSync.call(this, text);
      };
    }
  }

  if (window.CSSStyleDeclaration && CSSStyleDeclaration.prototype.setProperty) {
    var nativeSetProperty = CSSStyleDeclaration.prototype.setProperty;
    CSSStyleDeclaration.prototype.setProperty = function (name, value, priority) {
      try {
        if (typeof value === 'string' && value.indexOf('url(') !== -1) value = rewriteCssText(value);
      } catch (error) {
        /* keep the original value */
      }
      return priority === undefined
        ? nativeSetProperty.call(this, name, value)
        : nativeSetProperty.call(this, name, value, priority);
    };
  }

  // --- window.open, history --------------------------------------------------
  var nativeWindowOpen = window.open;
  if (typeof nativeWindowOpen === 'function') {
    window.open = function (url) {
      var args = Array.prototype.slice.call(arguments);
      if (typeof url === 'string') args[0] = rewrite(url);
      return nativeWindowOpen.apply(window, args);
    };
  }

  ['pushState', 'replaceState'].forEach(function (key) {
    var native = history[key];
    if (typeof native !== 'function') return;
    history[key] = function (state, title, url) {
      try {
        if (typeof url === 'string') url = rewrite(url);
      } catch (error) {
        /* keep the original url */
      }
      return native.call(history, state, title, url);
    };
  });

  // --- nodes added after load ------------------------------------------------
  if (typeof MutationObserver === 'function') {
    var observer = new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i += 1) {
        var record = records[i];
        if (record.type === 'characterData') {
          if (record.target && record.target.parentNode) rewriteStyleNode(record.target.parentNode);
          continue;
        }
        if (record.type === 'attributes' && record.target && record.target.nodeType === 1) {
          fixElement(record.target);
          continue;
        }
        var added = record.addedNodes || [];
        for (var j = 0; j < added.length; j += 1) fixElement(added[j]);
      }
    });
    var startObserver = function () {
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['src', 'href', 'srcset', 'poster', 'action', 'data-src', 'data-href', 'style'],
        characterData: true,
      });
      fixElement(document.documentElement);
    };
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', startObserver);
    else startObserver();
  }

  window.__PX_REWRITE__ = rewrite;
  window.__PX_REWRITE_SOCKET__ = rewriteSocket;
})();
