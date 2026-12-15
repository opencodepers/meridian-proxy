'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../../server');
const { listen, close } = require('../pipe-helper');
const { runEaglercraftPipeSession } = require('./eagler-util');
test('a real TuffNET login works through the pipe endpoint with play packets and a measured burst', async (t) => {
  const proxy = createServer({ allowPrivate: true, log: false, pipe: { heartbeatMs: 2500 } });
  const proxyPort = await listen(proxy);
  t.after(async () => {
    proxy.closePipe();
    proxy.closeAllConnections();
    await close(proxy);
  });
  const base = 'http://127.0.0.1:' + proxyPort;

  let result;
  try {
    result = await runEaglercraftPipeSession(base, 'tuff.ws', 'tuff');
  } catch (error) {
    if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET|handshake/i.test(String(error && error.message))) {
      t.skip('no network path to tuff.ws: ' + error.message);
      return;
    }
    throw error;
  }
  assert.equal(result.versionSeen, true, 'TuffNET sent its version packet over the pipe');
  assert.equal(result.loginSuccess, true, 'TuffNET accepted the login over the pipe');
  assert.ok(result.playPackets > 0, 'TuffNET sent play packets over the pipe');
  assert.ok(result.playBytes > 50000, 'the initial play burst arrived over the pipe (' + result.playBytes + ' bytes)');
  t.diagnostic(
    `TuffNET over pipe: ${result.playPackets} play packets, ${result.playBytes} bytes, ${result.bytesPerSecond} B/s over ${result.seconds.toFixed(2)}s`
  );
  console.log(
    `PIPE_TUFFNET play_packets=${result.playPackets} bytes=${result.playBytes} time=${result.seconds.toFixed(2)}s rate=${result.bytesPerSecond} B/s`
  );
});

test('a real CarrotCraft login reaches the server through the pipe endpoint', async (t) => {
  const proxy = createServer({ allowPrivate: true, log: false, pipe: { heartbeatMs: 2500 } });
  const proxyPort = await listen(proxy);
  t.after(async () => {
    proxy.closePipe();
    proxy.closeAllConnections();
    await close(proxy);
  });
  const base = 'http://127.0.0.1:' + proxyPort;

  let result;
  try {
    result = await runEaglercraftPipeSession(base, 'eagler.carrot-craft.org', 'carrot');
  } catch (error) {
    if (/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNREFUSED|ECONNRESET|handshake/i.test(String(error && error.message))) {
      t.skip('no network path to eagler.carrot-craft.org: ' + error.message);
      return;
    }
    throw error;
  }
  assert.equal(result.versionSeen, true, 'CarrotCraft sent its version packet over the pipe');
  assert.equal(result.loginSent, true, 'the login packet was sent over the pipe');
  const refusedByIp = /vpn|hosting|verification|Carrotcraft/i.test(result.disconnectText);
  assert.ok(
    result.loginSuccess || refusedByIp,
    'the pipe delivered the login and got either play packets or the server own refusal: ' + result.disconnectText
  );
  t.diagnostic(
    `CarrotCraft over pipe: loginSuccess=${result.loginSuccess} playPackets=${result.playPackets} disconnect=${JSON.stringify(result.disconnectText)}`
  );
  console.log(
    `PIPE_CARROTCRAFT login_success=${result.loginSuccess} play_packets=${result.playPackets} bytes=${result.playBytes} refusal=${JSON.stringify(result.disconnectText.slice(0, 600))}`
  );
});
