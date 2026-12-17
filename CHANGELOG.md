# Changelog

All notable changes to this project are in this file.

## 1.6.2 — 2026-12-17

Fix: the EaglercraftX 1.8.8 page reached its proxy socket but timed out during
the Minecraft handshake.

- Cause: EaglercraftX 1.8.8 registers its socket listeners as objects with a
  `handleEvent` method. The WebSocket wrapper used by the client hook accepted
  only function listeners, so the game never received the `open` event and
  never sent its handshake.
- Fix: `src/client-pipe-2.js` now accepts function listeners and objects with
  `handleEvent` in `addEventListener`, calls the object's `handleEvent`, and
  still removes the same object in `removeEventListener`.
- Regression test: `tests/pipe/client-cases.js` joins an echo socket with
  `handleEvent` listener objects, checks the open, message and close events,
  and checks that `removeEventListener` removes an object listener.
- CrazyGames URL rewriting is unchanged.
- Version bumped to 1.6.2 in `package.json`, the home page footer, and the
  health check.

## 1.6.1 — 2026-12-17

Fix: CrazyGames stayed on its loading skeletons and never showed the game list.

- Cause: CrazyGames' inline `__NEXT_DATA__` carries an `assetPrefix` on
  `https://builds.crazygames.com/portal-web`. Next.js sets its chunk loader to
  that direct base and passes each script URL as a `TrustedScriptURL` object.
  The client hook only rewrote strings, so `HTMLScriptElement.src` kept the
  direct URL. On a network that blocks direct hosts those chunks fail and the
  game list never renders; a browser with direct access hides the bug.
- Fix: `src/client.js` now converts `TrustedScriptURL`, `TrustedURL` and `URL`
  objects before rewriting URLs. `src/client-dom.js` also applies the rewrite
  to all URL attributes in `setAttribute`, including trusted values.
- Regression test: `tests/proxy.test.js` sets a CrazyGames-style chunk URL from
  a `TrustedScriptURL` through `script.src` and `setAttribute` and requires the
  proxy path. It fails before this fix.
- Proven in Chrome with direct requests blocked: CrazyGames loaded its game
  cards through the proxy instead of staying on skeletons. Existing
  EaglercraftX 1.20.6 and 1.8.8 joins still work.
- 35 tests pass.
- README: notes Trusted Types and URL objects in the client hook and the new
  regression test.
- Version bumped to 1.6.1 in `package.json`, the home page footer, and the
  health check.

## 1.6.0 — 2026-12-17

Fix: the EaglercraftX 1.20.6 WASM-GC client showed its server list and pinged
servers, but joining showed `connect.failed` / `Server Error Code 2` /
`Invalid Packet`.

- Cause: the WebSocket hook copied binary data later in a promise chain. The
  1.20.6 WASM client reuses its packet buffer as soon as `send()` returns, so
  its 81-byte profile packet (`0x07 ...`) left the hook with the first byte
  replaced by the `0x08` finish packet. The server decoded a malformed profile
  packet and answered `0xff 0x02 "Invalid Packet"`. The native and pipe paths
  both send through that chain.
- Fix: `src/client-pipe-5a.js` now snapshots binary data synchronously inside
  `send()`, before queueing or chaining. Native sends use that snapshot too.
- Regression test: `tests/pipe/client-cases.js` sends a binary frame, changes
  the buffer immediately, sends a second frame from a reused buffer, and checks
  that the echo matches the bytes at send time. It fails before this fix.
- Proven on a real join with the gx-launcher 1.20.6-wasm page through the HTTPS
  pipe: VoidsentMC answered login success (`0x09`) and sent play packets; the
  client entered the server. Existing TuffNET and CarrotCraft pipe tests pass.
  TuffNET delivered its initial play burst (about 87 KB); CarrotCraft returned
  its own VPN verification message.
- 34 tests pass.
- README: new gx-launcher 1.20.6-wasm section with the exact proxy URL and how
  to join, including the pipe flag for blocked networks.
- Version bumped to 1.6.0 in `package.json`, the home page footer, and the
  health check.

## 1.5.0 — 2026-12-15

New HTTPS pipe transport for networks that block WebSocket upgrades.

- New `/__p/pipe/<host>:<port>/<path>` endpoint. The server opens one upstream
  TCP/TLS connection per session, sends upstream bytes with POST requests, and
  returns downstream bytes as binary chunked records from a streaming GET, with
  a short-poll GET fallback. Heartbeats keep idle streams alive. Queues are
  bounded and pause upstream rather than dropping bytes; sessions close their
  upstream socket and time out when dead. The same host allow-list and path
  checks as `/p/wss/` apply. Handshake bytes are not logged.
- The client hook now wraps WebSocket with a WebSocket-compatible object
  (`send`, `onmessage`, `onclose`, `close`, `bufferedAmount`, `binaryType`). If
  the native WebSocket errors or closes before open, it retries that socket
  once over the pipe. It also honours `?__px_pipe=1` and
  `window.__PX_TRANSPORT__ = 'pipe' | 'poll' | 'socket'`, and remembers the mode
  that worked in localStorage `__px_ws_transport` so later visits skip the dead
  attempt. `?__px_transport=socket` forces normal sockets again.
- Tests: 33 pass. New tests cover 1 MB ordered echo in both directions, bounded
  queues, heartbeats, polling, the blocked-WebSocket fallback (200 KB binary
  echo), forced pipe and poll modes, real TuffNET login with play packets and
  its initial burst rate, and real CarrotCraft login (which reached the server
  and returned its own VPN verification message).
- Browser check: `tests/browser-pipe-harness.js` served a page with native
  WebSockets blocked; the hook fell back to the pipe, got its 128 KB echo back
  byte for byte, and saved the pipe mode.
- README: new section on the HTTPS pipe transport and its slower speed.

## 1.4.0 — 2026-12-15

Fix: a large single-file Eaglercraft page had no client hook, so its sockets
went straight from the browser and a blocked network could not join.

- The proxy now injects the client hook into every HTML page, however large.
  HTML above 12 MB is streamed instead of passed through unchanged. The hook is
  placed right after the opening `<head>` or before the first `<script>`, before
  the page's own inline scripts. Only the first 64 KB is scanned; a `<head>` or
  `<script>` tag split across stream chunks is handled, and the rest of the page
  streams through byte for byte.
- A large page with a `Content-Length` streams from the first chunk. A page with
  no declared length starts streaming when it crosses 12 MB. The 12 MB buffer
  path for small pages is unchanged.
- The EaglercraftX 1.20.6 WASM-GC page from `gx-launcher.github.io` (about
  47.6 MB) now gets `/__p/client.js` before its first inline script, so
  `WebSocket` and `Worker` calls are rewritten to `/p/...`.
- README: updated the 12 MB limit wording and the Eaglercraft section.
- Tests: 28 pass. New tests cover a 12.5 MB HTML page with a split `<head>` tag,
  hook placement before the first script, and rewritten `WebSocket` and `Worker`
  URLs, plus streaming-injector chunk boundaries.

## 1.3.0 — 2026-12-14

An in-game join through the relay is now proven.

- A plain EaglercraftX 1.8.8 client (`eaglercraftx.pages.dev`) loaded through the
  proxy booted, reached its server list, connected to a real game server, and
  Cudic played. The relay carries the real game protocol, not only the socket.
- README: the "Eaglercraft and other game servers" section now says a join works
  end to end, and how to open a client page through the proxy so its sockets go
  through the relay.
- README: new part "Passing a server's VPN check". Connect once, copy the code
  from the disconnect screen, enter it with your in-game name on the server's own
  verify page, then reconnect.
- README limits: two real limits replace the old unproven-join note. A server
  with a VPN or hosting block needs its own verification page (ArchMC refuses,
  CarrotCraft verifies), and `eaglercraft.com`'s play page needs its own signed
  launch, so it cannot start a client from a proxy address.
- No code change.

## 1.2.0 — 2026-12-14

Socket relay for game clients such as Eaglercraft.

- Any public host and port can be reached at `/p/wss/<host>:<port>/<path>`.
  Local and private addresses stay blocked unless `PROXY_ALLOW_PRIVATE=1`.
- The injected client now sends every `ws://` and `wss://` connection through the
  proxy, also when the page builds the address at run time, and also when the
  address is a bare host name with no scheme (`server.example.com:8080`). A bare
  name means `wss`; port 80 means `ws`.
- New **Relay** tab on the start page. Type a server address, see the proxy
  address, copy it, and see whether the socket opens.
- New `/__p/probe` endpoint. It tries the TCP or TLS connection first, so the
  Relay tab can say why a socket did not open.
- Frame limits raised in the tests to 64 MB payload and a 2 MB binary frame is
  proven byte for byte. The relay itself is a byte pipe: it never holds a whole
  frame.
- New test: a real public socket (`wss://ws.postman-echo.com/raw`) is relayed
  through the proxy. 26 tests pass.
- The start page styles and script moved to `public/home.css` and
  `public/home.js`.
- README: new section "Eaglercraft and other game servers", and the reCAPTCHA
  and login-callback limits are written down as known limits.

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
