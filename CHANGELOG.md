# Changelog

All notable changes to this project are in this file.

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
