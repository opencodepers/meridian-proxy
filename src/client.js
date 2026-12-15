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
        if (typeof input === 'string') fetch(input);
        /* no op */
      } catch (error) {
        /* keep the original request */
      }
    };
  }
