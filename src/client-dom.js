  // --- element attributes ----------------------------------------------------
  Element.prototype.setAttribute = function (name, value) {
    try {
      var lower = String(name).toLowerCase();
      if (URL_ATTRS.indexOf(lower) !== -1) {
        var rewritten = rewrite(value);
        if (typeof rewritten === 'string') value = rewritten;
      } else if (typeof value === 'string') {
        if (lower === 'srcset' || lower === 'imagesrcset') value = rewriteSrcset(value);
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
