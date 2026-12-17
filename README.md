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
   - `wss://server.example.com
