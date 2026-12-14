'use strict';

const { toProxyPath } = require('./urls');
const { version } = require('../package.json');

const SKIP_VALUE = /^(?:#|data:|blob:|javascript:|mailto:|tel:|sms:|about:|magnet:|file:|intent:)/i;
const PROXIED_PREFIX = /^\/(?:p|__p)(?:\/|$)/;

const URL_ATTRS = new Set([
  'href',
  'src',
  'action',
  'formaction',
  'poster',
  'background',
  'cite',
  'longdesc',
  'data-src',
  'data-href',
  'data-poster',
  'xlink:href',
]);
const SRCSET_ATTRS = new Set(['srcset', 'imagesrcset', 'data-srcset']);

function proxify(value, base) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  if (!raw) return null;
  if (SKIP_VALUE.test(raw)) return null;
  if (PROXIED_PREFIX.test(raw)) return null;
  const absolute = raw.startsWith('//') ? 'https:' + raw : raw;
  return toProxyPath(absolute, base);
}

function rewriteSrcset(value, pageUrl) {
  if (typeof value !== 'string' || !value) return value;
  return value
    .split(',')
    .map((part) => {
      const match = /^(\s*)(\S+)([\s\S]*)$/.exec(part);
      if (!match) return part;
      const next = proxify(match[2], pageUrl);
      return next ? match[1] + next + match[3] : part;
    })
    .join(',');
}

function rewriteCssUrls(css, pageUrl) {
  if (typeof css !== 'string' || !css) return css;
  let out = css.replace(/url\(\s*(['"]?)([^'")]*)\1\s*\)/gi, (whole, quote, value) => {
    const next = proxify(value, pageUrl);
    if (!next) return whole;
    return 'url(' + quote + next + quote + ')';
  });
  out = out.replace(/@import\s+(['"])([^'"]+)\1/gi, (whole, quote, value) => {
    const next = proxify(value, pageUrl);
    if (!next) return whole;
    return '@import ' + quote + next + quote;
  });
  return out;
}

function rewriteRefresh(value, pageUrl) {
  if (typeof value !== 'string' || !/url\s*=/i.test(value)) return null;
  return value.replace(/(url\s*=\s*['"]?)([^'";]+)/i, (whole, prefix, url) => {
    const next = proxify(url, pageUrl);
    return next ? prefix + next : whole;
  });
}

/**
 * Rewrite plain http(s) URLs that point at the proxied page's host inside JS or
 * JSON text. WebSocket URLs are left alone on purpose: the injected client hook
 * turns them into absolute proxy URLs at runtime.
 *
 * The result must stay an absolute URL. Page code does `new URL(value)` on these
 * strings, and a root-relative value throws "Invalid URL" there. So the proxy
 * origin is put in front when it is known.
 */
function rewriteJsText(text, pageUrl, proxyOrigin) {
  if (typeof text !== 'string' || !text) return text;
  let host;
  try {
    host = new URL(pageUrl).host;
  } catch {
    return text;
  }
  if (!host) return text;
  const hostname = host.replace(/:\d+$/, '');
  const escaped = hostname.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp('(https?):\\/\\/' + escaped + '(?::(\\d+))?(?![\\w.-])', 'gi');
  const prefix = proxyOrigin ? String(proxyOrigin).replace(/\/+$/, '') : '';
  return text.replace(pattern, (whole, scheme, port) =>
    prefix + '/p/' + scheme.toLowerCase() + '/' + hostname + (port ? ':' + port : '')
  );
}

function decodeAttributeValue(value) {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#0*34;/g, '"')
    .replace(/&#x0*22;/gi, '"')
    .replace(/&#0*38;/g, '&')
    .replace(/&#x0*26;/gi, '&')
    .replace(/&#0*39;/g, "'")
    .replace(/&#x0*27;/gi, "'");
}

function escapeAttributeValue(value) {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
}

function findTagEnd(html, start) {
  let quote = null;
  for (let i = start + 1; i < html.length; i += 1) {
    const ch = html[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === '>') return i;
  }
  return -1;
}

function isJavaScriptScriptTag(tag) {
  const match = /\stype\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
  if (!match) return true;
  const type = (match[1] || match[2] || match[3] || '').trim().toLowerCase();
  if (!type) return true;
  return type === 'module' || type.indexOf('javascript') !== -1 || type.indexOf('ecmascript') !== -1;
}

const ATTRIBUTE_PATTERN = /([^\s"'<>/=]+)(?:(\s*=\s*)("([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

function rewriteAttribute(name, attribute, value, pageUrl) {
  if (SRCSET_ATTRS.has(attribute)) {
    const next = rewriteSrcset(value, pageUrl);
    return next === value ? null : next;
  }
  if (attribute === 'style') {
    const next = rewriteCssUrls(value, pageUrl);
    return next === value ? null : next;
  }
  if (attribute === 'content' && name === 'meta') return rewriteRefresh(value, pageUrl);
  if (URL_ATTRS.has(attribute)) return proxify(value, pageUrl);
  return null;
}

function rewriteTag(tag, name, pageUrl) {
  const head = tag.slice(0, 1 + name.length);
  const rest = tag.slice(1 + name.length);
  const rewritten = rest.replace(ATTRIBUTE_PATTERN, (whole, attribute, equals, quoted, doubleQuoted, singleQuoted, bare) => {
    if (!equals) return whole;
    const rawValue = doubleQuoted !== undefined ? doubleQuoted : singleQuoted !== undefined ? singleQuoted : bare;
    const quote = doubleQuoted !== undefined ? '"' : singleQuoted !== undefined ? "'" : '';
    const lower = attribute.toLowerCase();

    if (lower === 'integrity') return '';

    const next = rewriteAttribute(name, lower, decodeAttributeValue(rawValue), pageUrl);
    if (next === null || next === rawValue) return whole;
    return attribute + equals + quote + escapeAttributeValue(next) + quote;
  });
  return head + rewritten;
}

function injectClientTags(pageUrl) {
  let site = null;
  try {
    const url = new URL(pageUrl);
    site = { scheme: url.protocol.slice(0, -1), host: url.host };
  } catch {
    site = null;
  }
  const config = JSON.stringify({ page: pageUrl, site }).replace(/</g, '\\u003c');
  return (
    '<script>window.__PX__=' + config + ';</script>' +
    '<script src="/__p/client.js?v=' + version + '"></script>'
  );
}

/**
 * Rewrite an HTML document, byte for byte where nothing changes.
 * ctx: { pageUrl, inject?: boolean }
 */
function rewriteHtml(html, ctx) {
  if (typeof html !== 'string' || !html) return html;
  const pageUrl = ctx.pageUrl;
  const inject = ctx.inject !== false;
  const lower = html.toLowerCase();

  let out = '';
  let i = 0;
  let injected = false;

  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      out += html.slice(i);
      break;
    }
    out += html.slice(i, lt);

    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      if (end === -1) {
        out += html.slice(lt);
        break;
      }
      out += html.slice(lt, end + 3);
      i = end + 3;
      continue;
    }

    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const end = html.indexOf('>', lt);
      if (end === -1) {
        out += html.slice(lt);
        break;
      }
      out += html.slice(lt, end + 1);
      i = end + 1;
      continue;
    }

    const nameMatch = /^<\/?([a-zA-Z][a-zA-Z0-9:-]*)/.exec(html.slice(lt, Math.min(lt + 64, html.length)));
    if (!nameMatch) {
      out += '<';
      i = lt + 1;
      continue;
    }
    const name = nameMatch[1].toLowerCase();
    const closing = html[lt + 1] === '/';
    const end = findTagEnd(html, lt);
    if (end === -1) {
      out += html.slice(lt);
      break;
    }

    if (closing) {
      out += html.slice(lt, end + 1);
      i = end + 1;
      continue;
    }

    const rawTag = html.slice(lt, end + 1);
    out += name === 'base' ? '' : rewriteTag(rawTag, name, pageUrl);
    i = end + 1;

    if (name === 'head' && inject && !injected) {
      out += injectClientTags(pageUrl);
      injected = true;
    }

    if (name === 'script' || name === 'style' || name === 'textarea' || name === 'title' || name === 'xmp') {
      const closeAt = lower.indexOf('</' + name, i);
      if (closeAt === -1) {
        out += html.slice(i);
        i = html.length;
        break;
      }
      const body = html.slice(i, closeAt);
      if (name === 'style') out += rewriteCssUrls(body, pageUrl);
      else out += body;
      const closeEnd = html.indexOf('>', closeAt);
      out += closeEnd === -1 ? '</' + name + '>' : html.slice(closeAt, closeEnd + 1);
      i = closeEnd === -1 ? html.length : closeEnd + 1;
    }
  }

  if (inject && !injected) {
    const htmlTag = /^\s*<html\b[^>]*>/i.exec(out);
    if (htmlTag) out = htmlTag[0] + injectClientTags(pageUrl) + out.slice(htmlTag[0].length);
    else out = injectClientTags(pageUrl) + out;
  }

  return out;
}

function rewriteCss(css, ctx) {
  return rewriteCssUrls(css, ctx.pageUrl);
}

function rewriteLocation(value, pageUrl) {
  if (typeof value !== 'string' || !value) return value;
  return proxify(value, pageUrl) || value;
}

function rewriteLinkHeader(value, pageUrl) {
  if (typeof value !== 'string') return value;
  return value.replace(/<([^>]+)>/g, (whole, url) => {
    const next = proxify(url, pageUrl);
    return next ? '<' + next + '>' : whole;
  });
}

function rewriteSetCookie(value, target, secure) {
  if (typeof value !== 'string' || !value) return value;
  const parts = value.split(';');
  const first = parts.shift();
  const kept = [];
  let sameSite = null;
  let hasSecure = false;

  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    const key = (eq === -1 ? trimmed : trimmed.slice(0, eq)).trim().toLowerCase();
    if (key === 'domain' || key === 'path') continue;
    if (key === 'secure') {
      hasSecure = true;
      continue;
    }
    if (key === 'samesite') {
      sameSite = trimmed.slice(eq + 1).trim();
      continue;
    }
    kept.push(trimmed);
  }

  kept.push('Path=/p/' + target.scheme + '/' + target.host);
  if (sameSite) {
    if (sameSite.toLowerCase() === 'none') kept.push(secure ? 'SameSite=None' : 'SameSite=Lax');
    else kept.push('SameSite=' + sameSite);
  }
  if (secure && (hasSecure || (sameSite && sameSite.toLowerCase() === 'none'))) kept.push('Secure');

  return [first, ...kept].join('; ');
}

module.exports = {
  proxify,
  rewriteSrcset,
  rewriteCssUrls,
  rewriteJsText,
  rewriteHtml,
  rewriteCss,
  rewriteLocation,
  rewriteLinkHeader,
  rewriteSetCookie,
  injectClientTags,
};
