# Meridian Proxy

Meridian Proxy is a web proxy that you run yourself. Your home page is a single
address bar. It opens **https://bloxd.io** by default, so Cudic can play the game
through his own address when the real one is blocked.

You can type any address. The server fetches the page, rewrites its links, files
and redirects, and sends everything back under one origin. Sockets pass through
to any host and port, so a browser game or an Eaglercraft client still connects.

## Run it

```sh
npm install
npm start
# open http://localhost:3000
```

## Use it

1. Open the start page.
2. The address bar holds `https://bloxd.io`. Press **Open**.
3. The game loads at `http://localhost:3000/p/https/bloxd.io/`.

You can also open a site directly:
`http://localhost:3000/p/https/bloxd.io/`

## How it works

- A proxied address looks like `/p/<scheme>/<host>/<path>`. For example
  `/p/https/bloxd.io/static/js/main.js`.
- The server fetches the page from the real site. It rewrites `href`, `src`,
  `srcset`, `action`, `poster`, inline `style="url(...)"`, `<style>` blocks,
  `meta refresh`, `Location` headers, `Link` headers and `Set-Cookie` headers.
- CSS `url()` and `@import` values are rewritten. JS and JSON files get their
  absolute same-origin URLs rewritten too, and the new value stays absolute: it
  is `https://your-host/p/https/bloxd.io/path`, not a bare `/p/...` path. Site
  code calls `new URL()` on those strings, and a relative path throws there.
- A small client script (`/__p/client.js`) is injected into every HTML page. It
  rewrites `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`,
  `Worker`, `window.open`, `history` and DOM attributes as the page runs. That
  covers script-made requests and nodes added after load.
- The client hook also rewrites `TrustedScriptURL`, `TrustedURL` and `URL`
  objects. Next.js sites such as CrazyGames load dynamic chunks from an asset
  host through Trusted Types; those chunks now go through the proxy too.
- The wrapped socket accepts normal function listeners and listener objects
  with a `handleEvent` method. EaglercraftX 1.8.8 uses listener objects, so it
  receives the open event and sends its Minecraft handshake through the proxy.
- Sockets are passed through on the HTTP upgrade path. The browser opens
  `wss://your-host/p/wss/host:port/path` and the proxy opens
  `wss://host:port/path`. Cookie and `Origin` headers are fixed up.
- Cookies stay per site. A cookie set by `bloxd.io` gets the path
  `/p/https/bloxd.io`, so it is never sent to another proxied site.
- Large and binary responses are streamed. HTML up to 12 MB is buffered so its
  links can be rewritten; larger HTML is streamed with the client hook injected
  in its first part. Compression is on for text.
- When WebSocket upgrades are blocked, the client hook can move a socket onto
  ordinary HTTPS requests at `/__p/pipe/<host>:<port>/<path>`: POST requests
  carry outgoing bytes and a streaming GET (with a polling GET fallback) carries
  incoming bytes. Both sides use one upstream TCP/TLS connection.
- `/healthz` returns `{"status":"ok"}` for uptime checks.

## Eaglercraft and other game servers

A game client that runs in the browser opens its own socket to a server address
that the player types. Meridian Proxy carries that socket.

### Use the Relay tab

1. Open the start page and choose **Relay**.
2. Type the address your client uses. Both forms work:
   - `wss://server.example.com`
   - `server.example.com:8080`
3. Press **Connect**. The tab checks the server, opens the socket, and shows
   **OK** with the proxy address, or the reason it failed.
4. Press **Copy** to copy the proxy address.

In a typed address, no scheme means `wss`. Port 80 means `ws`. Any other port is
kept as it is.

### Or let the page do it

In a page that the proxy serves, every `ws://` and `wss://` connection already
goes through the proxy. That includes:

- an address the player types into the page at run time,
- an address the page builds from a bare host name such as
  `server.example.com:8080`,
- a socket to a host that is not the page's own host.

So an Eaglercraft client that is itself loaded through the proxy can reach a
server without any change to the client.

The hook goes into every HTML page, including very large single-file clients.
For example, the EaglercraftX 1.20.6 WASM-GC page at
`/p/https/gx-launcher.github.io/game/1.20.6-wasm/index.html` is about 47.6 MB.
The proxy streams that page, injects the hook right after `<head>` before the
page's own inline scripts, and passes the rest through unchanged. The hook is running before the client can capture `WebSocket`, so the client's sockets go
through `/p/wss/...`. The `Worker` wrapper is in place before page scripts run
too.

### gx-launcher 1.20.6-wasm

The gx-launcher EaglercraftX 1.20.6 WASM-GC client runs through this proxy at:

`https://meridian-proxy-nm8a.onrender.com/p/https/gx-launcher.github.io/game/1.20.6-wasm/index.html`

To join a server:

1. Open that address in Chrome or another desktop browser.
2. Press any key to enable sound and wait for the main menu. Choose
   **Multiplayer** and accept the third-party play notice.
3. Pick a server and press **Join Server**, or press **Add Server** and enter
   `wss://mc.voidsent.net`. VoidsentMC is proven to let a proxy connection join.
   CarrotCraft may show its own VPN verification code.
4. On a network that blocks WebSocket upgrades, add `?__px_pipe=1` to the
   address (the hook also falls back to the pipe on its own). The pipe carries
   the full 1.20.6 handshake and play stream, and the page remembers the mode
   for later visits.

### When a network blocks WebSocket upgrades

When a network blocks WebSocket upgrades, the client hook retries a failed
socket once over the HTTPS pipe at `/__p/pipe/<host>:<port>/<path>`. The hook
keeps a normal WebSocket-compatible object for the page: it sends outgoing bytes
with POST requests and receives incoming bytes from a streaming GET, with a
polling GET fallback. The server opens one upstream TCP/TLS connection per
session, keeps queued bytes bounded, sends a heartbeat every few seconds, and
times out dead sessions. This pipe is slower than a direct socket, so the hook
still tries a normal socket first and remembers which mode worked in
localStorage for later visits. To force the pipe, add `?__px_pipe=1` to the page
address, or set `window.__PX_TRANSPORT__` to `'pipe'` (or `'poll'`); use
`?__px_transport=socket` to force a normal socket again. At school, open
a client page with `?__px_pipe=1` to skip the failed WebSocket attempt.

### A join works end to end

A full join is proven through the relay. Cudic loaded a plain EaglercraftX 1.8.8
client from `eaglercraftx.pages.dev` through the proxy. The client booted, showed
its server list, connected to a real game server, and he played. The relay
carries the real game protocol, not only the socket.

The EaglercraftX 1.20.6 WASM-GC client at the URL above also joins a real server
through the proxy. In version 1.6.0, VoidsentMC accepted its login and sent the
initial play stream through the HTTPS pipe, and the client entered the game.
Version 1.6.0 also fixes a 1.20.6-only packet corruption: the client reuses a
binary packet buffer immediately after `send()`, so the hook now copies the
bytes before it queues them.

To let someone else run a client through the proxy, open the client page through
the proxy, for example `/p/https/eaglercraftx.pages.dev/`. The page hook sends
the client's sockets through the relay. No client setting or file change is
needed.

### Passing a server's VPN check

Some game servers block VPN and hosting addresses. Those servers refuse a proxy
address too. Several of them give you a way through:

1. Connect once. The server disconnects you and shows a code.
2. Copy the code.
3. Open the server's own verify page in a new tab. For CarrotCraft (MercuryMC)
   it is `verify.carrot-craft.org`.
4. Enter the code and your Minecraft name there.
5. Reconnect. The server lets you in.

The verify page says the check lasts for your future logins from the same
network. Keep the same proxy address, or do the check again.

### What it does

- `/p/wss/<host>:<port>/<path>` and `/p/ws/<host>:<port>/<path>` reach any
  public host on any port.
- The socket is a byte pipe. Frames, both text and binary, go through untouched.
  The proxy never holds a whole frame in memory, so a big Minecraft frame is
  fine. The tests send a 2 MB binary frame and compare every byte.
- The proxy sets `Host` and `Origin` to match the game server, and passes the
  cookies of that site.

### What it cannot do

- Local and private addresses stay blocked, unless you set
  `PROXY_ALLOW_PRIVATE=1` on your own machine.
- The game server's certificate is checked. A server with a self-signed or
  expired certificate fails, the same as it would in the browser.
- The game's own bot check can still refuse a proxy address, and a game server
  can refuse the proxy when it blocks VPN and hosting addresses. See **Limits**.
- It carries WebSocket only. It does not carry raw UDP or a non-HTTP protocol.

## Put it on a host

### Docker (any VPS or container host)

```sh
docker build -t meridian-proxy .
docker run -p 3000:3000 -e PORT=3000 meridian-proxy
```

Put a TLS proxy in front (Caddy, nginx, or the host's own TLS). Sockets must
be allowed through. On nginx add:

```nginx
proxy_set_header Upgrade $http_upgrade;
proxy_set_header Connection "upgrade";
proxy_read_timeout 3600s;
```

### Render (one click)

The repo has `render.yaml`. In Render choose **New > Blueprint**, pick the repo,
and apply. Or make a Web Service by hand:

- Build command: `npm install`
- Start command: `npm start`
- Health check path: `/healthz`

Render sets `PORT` itself and terminates TLS. Sockets work on the free plan.

### Railway (one click)

1. In Railway choose **New Project > Deploy from GitHub repo**.
2. Pick the repo. Railway finds Node and runs `npm start`.
3. Open **Settings > Networking > Generate Domain**.

Railway sets `PORT`. Sockets work with no extra setting.

### Fly.io (one click)

```sh
fly launch --no-deploy   # keeps the included fly.toml
fly deploy
```

Then `fly open`. Fly allows sockets by default. Change `app` and
`primary_region` in `fly.toml` first.

### GitHub Pages cannot run this

GitHub Pages only serves static files. This proxy needs a Node.js server for
fetching, rewriting and socket upgrades. Use one of the hosts above.

## Settings

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on. |
| `PROXY_ALLOW_PRIVATE` | `0` | Set to `1` to allow local and private addresses. |
| `PROXY_TLS_VERIFY` | `1` | Set to `0` to skip TLS checks on the site. Do not use this in public. |
| `PROXY_LOG` | `1` | Set to `0` to stop the access log lines. |

## Tests

```sh
npm test
```

The tests use `node:test`. They cover the rewriter, the HTTP path, the socket
path, a 2 MB binary frame, an any-host and any-port socket, one real public
socket that is relayed through the proxy, and a 12.5 MB HTML page whose hook is
injected before its first script. They also cover the HTTPS pipe: ordered bytes
with a 1 MB loopback burst, heartbeats and polling, a blocked WebSocket falling
back from the page hook, a 1.20.6 binary frame whose caller reuses the buffer
right after `send()`, TrustedScriptURL and URL values used by dynamic Next.js
loaders, socket listener objects with `handleEvent`, and real TuffNET and
CarrotCraft handshakes through the pipe. `tests/browser-pipe-harness.js` serves a page for a real browser check
with native WebSockets blocked.

## Limits

- One origin, path prefix. Sites that hard-code `location.host` checks, or that
  need a separate cookie domain per asset host, can break.
- Small HTML (up to 12 MB) is read into memory to rewrite its links. Larger
  HTML is streamed: the client hook is still injected right after `<head>` (or
  before the first `<script>`), and the rest of the page is passed through
  unchanged without link rewriting.
- Non-UTF-8 HTML is read as UTF-8.
- A very long URL split across two stream chunks (over 4 KB) may not be rewritten.
- **reCAPTCHA cannot pass through a proxy.** bloxd.io and some other games check
  the browser with reCAPTCHA v3, and the site key is bound to the game's own
  domains. On a proxy address the widget reports
  `ERROR for site owner: Invalid domain for site key`, so no token is made and
  the game does not start. No proxy-side change can pass that check; it is the
  game's own block.
- **A server with a VPN or hosting block needs its own verification page.** Some
  Eaglercraft servers refuse VPN and hosting addresses, and a proxy address is
  one of those. ArchMC answers `VPN Detected — VPNs are not allowed on our
  network` and gives no way through. CarrotCraft (MercuryMC) gives a code on the
  disconnect screen: enter the code and your Minecraft name on
  `verify.carrot-craft.org`, then reconnect. See **Passing a server's VPN
  check**.
- **eaglercraft.com's own play page needs its own signed launch.** Its game host
  `iframe.eaglercraft.org` answers `401` without the site's signed launch token,
  so the version buttons stay disabled when that page is opened through a proxy.
  That gate is the site's own. Use a client page that runs on its own, such as
  `eaglercraftx.pages.dev`.
- **Login callbacks cannot pass either.** Google, Discord, Apple and Microsoft
  logins send the browser back to an address registered by the game, such as
  `https://bloxd.io/auth-callback/discord`. A proxy address is not that address,
  so the login is refused.
- A browser without a working GPU cannot show a 3D game, even when the page and
  the proxy are fine.
- A URL that a script builds without the client hook (for example a root-relative
  path inside injected CSS) is sent to the right site with one short redirect,
  as long as the request carries the proxied page as `Referer`.
- Service workers inside a proxied page are not adjusted. If a site registers
  one, its cache scope can be wrong.
- This is an open socket relay as well as an open web proxy. Anyone who can
  reach it can open a socket to any public host. Add a login or a network rule
  before you make it public.

## What this proxy does not do

- It does not hide your IP from the site.
- It does not change page content, except links and the injected client script.
- It does not store browsing history, request bodies or cookies on disk.
- It does not log in for you, solve captchas, or bypass a site's own blocks.
- It does not proxy UDP or non-HTTP traffic.
- It does not keep a cache.

## Licence

MIT. See `LICENSE`.
