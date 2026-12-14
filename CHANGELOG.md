# Changelog

All notable changes to this project are in this file.

## 1.1.0 — 2026-12-14

Fix: a game could not be joined through the proxy.

- JS, JSON and CSS text rewriting now puts the proxy's own address in front of
  every rewritten link, so the link stays an absolute URL. Before, the link was
  a root-relative `/p/...` path, and site code that calls `new URL(value)` threw
  `TypeError: Invalid URL`. On bloxd.io that error stopped the account setup, so
  the social WebSocket never opened: the "Top Custom Games" row stayed empty and
  the lobby list never loaded.
- The public address of the proxy is kept before the `Host` header is changed to
  the site's host. Responses need it to build those absolute links.
- Tests: a rewritten link must parse as an absolute URL, and a plain `http` link
  keeps its own scheme in the proxy path.

## 1.0.0 — 2026-12-14

First release.

- One-origin web proxy under `/p/<scheme>/<host>/<path>`.
- Start page with an address bar that defaults to `https://bloxd.io`.
- HTML, CSS, JS and JSON rewriting: absolute and root-relative links, `srcset`,
  inline `style` `url()`, `<style>` blocks, `meta refresh`, redirects, `Link`
  headers and `Set-Cookie` headers.
- Injected client script that rewrites `fetch`, `XMLHttpRequest`, `WebSocket`,
  `EventSource`, `sendBeacon`, `Worker`, `window.open`, `history` and new DOM
  nodes at runtime.
- WebSocket passthrough on the HTTP upgrade path, with `Host`, `Origin`,
  `Referer` and cookie fix-ups.
- Per-site cookies by path scope.
- Streaming for binary and large responses, buffered rewrite for HTML,
  compression for text.
- Health endpoint at `/healthz`.
- Styled error page when a site refuses the connection.
- Optional block on local and private upstream addresses.
- Tests with `node:test` for the rewriter, the HTTP path and the WebSocket path.
- Dockerfile, `render.yaml`, `fly.toml`, and host notes.
