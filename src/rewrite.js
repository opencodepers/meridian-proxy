'use strict';

const { Transform } = require('node:stream');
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

const HTML_INJECT_SCAN_LIMIT = 64 * 1024;

function equalsAsciiFold(buf, offset, text, limit) {
  if (offset < 0 || offset + text.length > limit) return false;
  for (let i = 0; i < text.length; i += 1) {
    let byte = buf[offset + i];
    if (byte >= 65 && byte <= 90) byte += 32;
    if (byte !== text.charCodeAt(i)) return false;
  }
  return true;
}

function findBufferTagEnd(buf, start, limit) {
  let quote = 0;
  for (let i = start; i < limit; i += 1) {
    const byte = buf[i];
    if (quote) {
      if (byte === quote) quote = 0;
      continue;
    }
    if (byte === 34 || byte === 39) {
      quote = byte;
      continue;
    }
    if (byte === 62) return i;
  }
  return -1;
}

function readTagName(buf, lt, limit) {
  let i = lt + 1;
  let closing = false;
  if (buf[i] === 47) {
    closing = true;
    i += 1;
  }
  const nameStart = i;
  while (i < limit) {
    const byte = buf[i];
    const letter = (byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122);
    const digit = byte >= 48 && byte <= 57;
    if (letter || digit || byte === 58 || byte === 45) i += 1;
    else break;
  }
  if (i === nameStart) return null;
  return { name: buf.toString('ascii', nameStart, i).toLowerCase(), closing, end: i };
}

function findRawTextClose(buf, name, from, limit) {
  let i = from;
  while (i < limit) {
    const lt = buf.indexOf(0x3c, i);
    if (lt === -1 || lt >= limit) return -1;
    if (buf[lt + 1] === 47) {
      const info = readTagName(buf, lt, limit);
      if (info && info.closing && info.name === name) {
        const end = findBufferTagEnd(buf, info.end, limit);
        return end === -1 ? -1 : end + 1;
      }
    }
    i = lt + 1;
  }
  return -1;
}

/**
 * Find where the client hook goes in the first bytes of an HTML document.
 * Returns the byte offset after the opening <head> tag, or before the first
 * <script> tag. Returns null when the scan window has no answer yet.
 */
function findInjectionPoint(buf, limit) {
  let i = 0;
  while (i < limit) {
    const lt = buf.indexOf(0x3c, i);
    if (lt === -1 || lt >= limit) return null;
    if (lt + 1 >= limit) return null;
    const next = buf[lt + 1];

    if (next === 33) {
      if (lt + 2 >= limit) return null;
      if (buf[lt + 2] === 45) {
        if (lt + 3 >= limit) return null;
        if (buf[lt + 3] === 45) {
          const close = buf.indexOf('-->', lt + 4, 'latin1');
          if (close === -1 || close + 3 > limit) return null;
          i = close + 3;
          continue;
        }
      }
      const end = buf.indexOf(0x3e, lt + 2);
      if (end === -1 || end >= limit) return null;
      i = end + 1;
      continue;
    }

    if (next === 63) {
      const end = buf.indexOf(0x3e, lt + 2);
      if (end === -1 || end >= limit) return null;
      i = end + 1;
      continue;
    }

    const info = readTagName(buf, lt, limit);
    if (!info) {
      i = lt + 1;
      continue;
    }
    if (info.closing) {
      const end = findBufferTagEnd(buf, info.end, limit);
      if (end === -1) return null;
      i = end + 1;
      continue;
    }
    if (info.name === 'head') {
      const end = findBufferTagEnd(buf, info.end, limit);
      if (end === -1) return null;
      return end + 1;
    }
    if (info.name === 'script') return lt;

    const end = findBufferTagEnd(buf, info.end, limit);
    if (end === -1) return null;
    if (
      info.name === 'style' ||
      info.name === 'textarea' ||
      info.name === 'title' ||
      info.name === 'xmp'
    ) {
      const closeEnd = findRawTextClose(buf, info.name, end + 1, limit);
      if (closeEnd === -1) return null;
      i = closeEnd;
      continue;
    }
    i = end + 1;
  }
  return null;
}

function fallbackInjectionPoint(buf, limit) {
  const end = Math.min(buf.length, limit);
  let i = 0;
  while (i < end) {
    const lt = buf.indexOf(0x3c, i);
    if (lt === -1 || lt >= end) break;
    if (lt + 1 >= end) break;
    const next = buf[lt + 1];
    if (next === 33) {
      if (lt + 2 < end && buf[lt + 2] === 45 && lt + 3 < end && buf[lt + 3] === 45) {
        const close = buf.indexOf('-->', lt + 4, 'latin1');
        if (close === -1 || close + 3 > end) break;
        i = close + 3;
        continue;
      }
      const close = buf.indexOf(0x3e, lt + 2);
      if (close === -1 || close >= end) break;
      i = close + 1;
      continue;
    }
    if (next === 63) {
      const close = buf.indexOf(0x3e, lt + 2);
      if (close === -1 || close >= end) break;
      i = close + 1;
      continue;
    }
    const info = readTagName(buf, lt, end);
    if (!info) {
      i = lt + 1;
      continue;
    }
    const tagEnd = findBufferTagEnd(buf, info.end, end);
    if (tagEnd === -1) break;
    if (!info.closing && info.name === 'html') return tagEnd + 1;
    i = tagEnd + 1;
  }
  const prefix = buf.toString('latin1', 0, end);
  const doctype = /^\s*<!doctype[^>]*>/i.exec(prefix);
  if (doctype) return doctype[0].length;
  return 0;
}

/**
 * Stream HTML through unchanged, except for the client hook. Only the first
 * scan window is held, so a huge page never lands in memory. The scan works on
 * bytes and waits when <head> or <script> is split across chunks.
 */
function createHtmlStreamInjector(pageUrl, options = {}) {
  const scanLimit =
    Number.isFinite(options.scanLimit) && options.scanLimit > 0
      ? options.scanLimit
      : HTML_INJECT_SCAN_LIMIT;
  const injection = Buffer.from(injectClientTags(pageUrl), 'utf8');
  let pending = [];
  let pendingSize = 0;
  let injected = false;

  function emit(buf, at) {
    injected = true;
    pending = [];
    pendingSize = 0;
    if (buf.length === 0) return injection;
    return Buffer.concat([buf.subarray(0, at), injection, buf.subarray(at)]);
  }

  return new Transform({
    transform(chunk, encoding, callback) {
      try {
        if (!chunk || chunk.length === 0) return callback();
        if (injected) return callback(null, chunk);
        pending.push(chunk);
        pendingSize += chunk.length;
        const buf = pending.length === 1 ? pending[0] : Buffer.concat(pending);
        const limit = Math.min(buf.length, scanLimit);
        const at = findInjectionPoint(buf, limit);
        if (at !== null) {
          callback(null, emit(buf, at));
          return;
        }
        if (pendingSize >= scanLimit) {
          callback(null, emit(buf, fallbackInjectionPoint(buf, limit)));
          return;
        }
        callback();
      } catch (error) {
        callback(error);
      }
    },
    flush(callback) {
      try {
        if (injected) return callback();
        const buf =
          pending.length === 0
            ? Buffer.alloc(0)
            : pending.length === 1
              ? pending[0]
              : Buffer.concat(pending);
        const limit = Math.min(buf.length, scanLimit);
        callback(null, emit(buf, fallbackInjectionPoint(buf, limit)));
      } catch (error) {
        callback(error);
      }
    },
  });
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
  createHtmlStreamInjector,
};
