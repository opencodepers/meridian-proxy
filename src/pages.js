'use strict';

function escape(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function errorPage({ status = 502, title = 'Something went wrong', message = '', detail = '', url = '' }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>${escape(title)}</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='8' fill='%230A0C0C'/%3E%3Ccircle cx='16' cy='16' r='6' fill='%238FE3B0'/%3E%3C/svg%3E">
<style>
:root{
  --bg:#08090A; --panel:#0C0E0F; --line:#1C2022; --text:#ECEEEC; --muted:#9AA1A0; --accent:#8FE3B0;
  --sans:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,Helvetica,Arial,sans-serif;
}
*{box-sizing:border-box}
body{
  margin:0; min-height:100vh; background:radial-gradient(1100px 560px at 50% -10%,#101413 0%,var(--bg) 62%);
  color:var(--text); font-family:var(--sans); -webkit-font-smoothing:antialiased;
  display:flex; align-items:center; justify-content:center; padding:32px 24px;
}
main{width:100%; max-width:620px}
.eyebrow{margin:0 0 18px; font-size:11px; letter-spacing:.2em; text-transform:uppercase; color:var(--accent)}
h1{margin:0 0 14px; font-size:clamp(26px,4vw,38px); line-height:1.12; letter-spacing:-.02em; font-weight:500}
p{margin:0 0 8px; color:var(--muted); font-size:15px; line-height:1.6}
.code{display:inline-block; margin-top:22px; padding:4px 8px; border:1px solid var(--line); border-radius:6px; font-size:12px; color:var(--muted)}
.url{margin-top:26px; padding:14px 16px; border:1px solid var(--line); border-left:2px solid var(--accent); border-radius:10px; background:var(--panel); font-size:13px; color:var(--muted); word-break:break-all}
a{color:var(--text); text-decoration:none; border-bottom:1px solid var(--line)}
a:hover{border-color:var(--accent)}
.back{display:inline-block; margin-top:28px; font-size:13px; letter-spacing:.02em}
</style>
</head>
<body>
<main>
  <p class="eyebrow">Meridian Proxy · ${escape(status)}</p>
  <h1>${escape(title)}</h1>
  <p>${escape(message)}</p>
  ${detail ? `<p>${escape(detail)}</p>` : ''}
  ${url ? `<p class="url">${escape(url)}</p>` : ''}
  <a class="back" href="/">Back to the start page</a>
</main>
</body>
</html>`;
}

module.exports = { errorPage };
