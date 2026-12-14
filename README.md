# Meridian Proxy

Meridian Proxy is a web proxy that you run yourself. Your home page is a single
address bar. It opens **https://bloxd.io** by default, so Cudic can play the game
through his own address when the real one is blocked.

You can type any address. The server fetches the page, rewrites its links, files
and redirects, and sends everything back under one origin. WebSockets pass
through, so a real browser game still connects.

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
- WebSockets are passed through on the HTTP upgrade path. The browser opens
  `wss://your-host/p/wss/bloxd.io/socket` and the proxy connects to
  `wss://bloxd.io/socket`. Cookie and `Origin` headers are fixed up.
- Cookies stay per site. A cookie set by `bloxd.io` gets the path
  `/p/https/bloxd.io`, so it is never sent to another proxied site.
- Large and binary responses are streamed. HTML is buffered only so it can be
  rewritten. Compression is on for text.
- `/healthz` returns `{"status":"ok"}` for uptime checks.

## Put it on a host

### Docker (any VPS or container host)

```sh
docker build -t meridian-proxy .
docker run -p 3000:3000 -e PORT=3000 meridian-proxy
```

Put a TLS proxy in front (Caddy, nginx, or the host's own TLS). WebSockets must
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

Render sets `PORT` itself and terminates TLS. WebSockets work on the free plan.

### Railway (one click)

1. In Railway choose **New Project > Deploy from GitHub repo**.
2. Pick the repo. Railway finds Node and runs `npm start`.
3. Open **Settings > Networking > Generate Domain**.

Railway sets `PORT`. WebSockets work with no extra setting.

### Fly.io (one click)

```sh
fly launch --no-deploy   # keeps the included fly.toml
fly deploy
```

Then `fly open`. Fly allows WebSockets by default. Change `app` and
`primary_region` in `fly.toml` first.

### GitHub Pages cannot run this

GitHub Pages only serves static files. This proxy needs a Node.js server for
fetching, rewriting and WebSocket upgrades. Use one of the hosts above.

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

The tests use `node:test` and cover the rewriter, the HTTP path and the
WebSocket path. The WebSocket test starts a real socket server, connects through
the proxy, and checks text frames, binary frames, the path, the `Host` header and
the `Origin` header.

## Limits

- One origin, path prefix. Sites that hard-code `location.host` checks, or that
  need a separate cookie domain per asset host, can break.
- HTML is read into memory to rewrite it. Pages above 12 MB are passed through
  unchanged.
- Non-UTF-8 HTML is read as UTF-8.
- A very long URL split across two stream chunks (over 4 KB) may not be rewritten.
- Sites behind Cloudflare bot checks, reCAPTCHA or a login wall can still refuse
  the proxy. reCAPTCHA checks the address in the browser against a list of
  allowed sites, so a game that needs it may stop at that step. The proxy sends
  the real `Host`, `Origin` and `Referer`, but a site can block any client it
  wants.
- A browser without a working GPU cannot show the 3D game, even when the page
  and the proxy are fine.
- A URL that a script builds without the client hook (for example a root-relative
  path inside injected CSS) is sent to the right site with one short redirect,
  as long as the request carries the proxied page as `Referer`.
- Service workers inside a proxied page are not adjusted. If a site registers
  one, its cache scope can be wrong.
- This is an open proxy. Anyone who can reach it can fetch pages through it.
  Add a login or a network rule before you make it public.

## What this proxy does not do

- It does not hide your IP from the site.
- It does not change page content, except links and the injected client script.
- It does not store browsing history, request bodies or cookies on disk.
- It does not log in for you, solve captchas, or bypass a site's own blocks.
- It does not proxy UDP or non-HTTP traffic.
- It does not keep a cache.

## Licence

MIT. See `LICENSE`.
