(function () {
  'use strict';

  var tabs = Array.prototype.slice.call(document.querySelectorAll('[data-tab]'));
  var panels = {
    play: document.getElementById('panel-play'),
    relay: document.getElementById('panel-relay'),
  };

  function showTab(name) {
    Object.keys(panels).forEach(function (key) {
      if (panels[key]) panels[key].hidden = key !== name;
    });
    tabs.forEach(function (tab) {
      tab.classList.toggle('on', tab.getAttribute('data-tab') === name);
      tab.setAttribute('aria-selected', tab.getAttribute('data-tab') === name ? 'true' : 'false');
    });
    if (name === 'play') {
      document.getElementById('address').focus();
    } else {
      document.getElementById('server').focus();
    }
  }

  tabs.forEach(function (tab) {
    tab.addEventListener('click', function () {
      showTab(tab.getAttribute('data-tab'));
    });
  });

  // --- Play tab ------------------------------------------------------------
  var form = document.getElementById('open-form');
  var input = document.getElementById('address');
  var hint = document.getElementById('hint');
  var defaultHint = hint ? hint.textContent : '';

  function parseSite(raw) {
    var value = String(raw || '').trim();
    if (!value) return null;
    var withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : 'https://' + value;
    try {
      return new URL(withScheme);
    } catch (error) {
      return null;
    }
  }

  if (form && input && hint) {
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var url = parseSite(input.value);
      var allowed = url && (url.protocol === 'http:' || url.protocol === 'https:');
      if (!allowed) {
        hint.textContent = 'Enter an http or https address, for example https://bloxd.io';
        hint.classList.add('bad');
        input.focus();
        return;
      }
      hint.textContent = defaultHint;
      hint.classList.remove('bad');
      if (url.host === location.host && url.pathname.indexOf('/p/') === 0) {
        location.href = url.pathname + url.search;
        return;
      }
      location.href = '/p/' + url.protocol.slice(0, -1) + '/' + url.host + (url.pathname || '/') + url.search;
    });

    input.addEventListener('input', function () {
      hint.textContent = defaultHint;
      hint.classList.remove('bad');
    });
    input.addEventListener('focus', function () {
      input.select();
    });
  }

  // --- Relay tab -----------------------------------------------------------
  var relayForm = document.getElementById('relay-form');
  var serverInput = document.getElementById('server');
  var relayHint = document.getElementById('relay-hint');
  var relayOut = document.getElementById('relay-out');
  var relayUrlNode = document.getElementById('relay-url');
  var relayStatus = document.getElementById('relay-status');
  var relayStatusText = document.getElementById('relay-status-text');
  var copyButton = document.getElementById('relay-copy');
  var socket = null;
  var currentAddress = '';

  var defaultRelayHint = relayHint ? relayHint.textContent : '';
  var outerScheme = location.protocol === 'https:' ? 'wss' : 'ws';

  function setStatus(state, text) {
    relayStatus.className = 'status ' + state;
    relayStatusText.textContent = text;
  }

  function say(text, bad) {
    relayHint.textContent = text;
    relayHint.classList.toggle('bad', Boolean(bad));
  }

  // Read the address the way a player types it: host, host:port, or a full
  // ws:// or wss:// address. No scheme means wss, or ws for port 80.
  function parseServer(raw) {
    var text = String(raw || '').trim();
    if (!text) return null;
    var withScheme = text;
    if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) {
      var portMatch = /:(\d+)(?:\/|$)/.exec(text);
      withScheme = (portMatch && portMatch[1] === '80' ? 'ws://' : 'wss://') + text;
    }
    var url;
    try {
      url = new URL(withScheme);
    } catch (error) {
      return null;
    }
    if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return null;
    if (!url.host) return null;
    var scheme = url.protocol.slice(0, -1);
    return {
      inner: scheme,
      host: url.host,
      path: (url.pathname || '/') + url.search,
      proxyPath: '/p/' + scheme + '/' + url.host + (url.pathname || '/') + url.search,
      probeTarget: url.protocol + '//' + url.host + '/',
    };
  }

  function closeSocket() {
    if (socket) {
      try {
        socket.close();
      } catch (error) {
        /* already gone */
      }
      socket = null;
    }
  }

  function openSocket(parsed) {
    closeSocket();
    var address = outerScheme + '://' + location.host + parsed.proxyPath;
    currentAddress = address;
    relayUrlNode.textContent = address;
    relayOut.hidden = false;
    setStatus('wait', 'Connecting to ' + parsed.host + ' ...');

    var ws;
    try {
      ws = new WebSocket(address);
    } catch (error) {
      setStatus('bad', 'The browser refused that address: ' + (error && error.message ? error.message : error));
      return;
    }
    socket = ws;
    ws.binaryType = 'arraybuffer';

    ws.addEventListener('open', function () {
      setStatus('ok', 'Open. The proxy holds a live socket to ' + parsed.host + '.');
    });
    ws.addEventListener('error', function () {
      if (socket !== ws) return;
      setStatus('bad', 'The socket did not open. The server may be down, or it may refuse this proxy.');
    });
    ws.addEventListener('close', function (event) {
      if (socket !== ws) return;
      socket = null;
      setStatus('bad', 'The socket closed (code ' + event.code + ').');
    });
  }

  function probe(parsed) {
    return fetch('/__p/probe?target=' + encodeURIComponent(parsed.probeTarget), { cache: 'no-store' })
      .then(function (response) {
        return response.json();
      })
      .catch(function () {
        return { ok: false, detail: 'The proxy did not answer the check.' };
      });
  }

  if (relayForm && serverInput) {
    relayForm.addEventListener('submit', function (event) {
      event.preventDefault();
      var parsed = parseServer(serverInput.value);
      if (!parsed) {
        say('Enter a socket address, for example wss://server.example.com or server.example.com:8080', true);
        serverInput.focus();
        return;
      }
      say(defaultRelayHint, false);
      relayHint.textContent = 'Checking ' + parsed.host + ' ...';
      probe(parsed).then(function (result) {
        if (result && result.ok) {
          relayHint.textContent = result.detail || defaultRelayHint;
          openSocket(parsed);
          return;
        }
        relayHint.textContent = (result && result.detail) || 'The server did not answer.';
        relayHint.classList.add('bad');
        relayOut.hidden = false;
        relayUrlNode.textContent = outerScheme + '://' + location.host + parsed.proxyPath;
        setStatus('bad', (result && result.detail) || 'The server did not answer.');
      });
    });

    serverInput.addEventListener('input', function () {
      say(defaultRelayHint, false);
    });
    serverInput.addEventListener('focus', function () {
      serverInput.select();
    });
  }

  if (copyButton) {
    copyButton.addEventListener('click', function () {
      if (!currentAddress) return;
      var done = function () {
        copyButton.textContent = 'Copied';
        setTimeout(function () {
          copyButton.textContent = 'Copy';
        }, 1500);
      };
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(currentAddress).then(done, function () {});
        return;
      }
      var range = document.createRange();
      range.selectNodeContents(relayUrlNode);
      var selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      try {
        document.execCommand('copy');
        done();
      } catch (error) {
        /* leave the text selected */
      }
    });
  }

  window.addEventListener('beforeunload', closeSocket);
})();
