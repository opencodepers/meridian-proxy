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

