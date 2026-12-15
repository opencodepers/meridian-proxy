'use strict';
const { connectPipeWebSocket, waitForWsOpen } = require('../pipe-helper');
const { delay, eaglercraftHandshake, eaglercraftLogin } = require('./util');
async function runEaglercraftPipeSession(base, host, label) {
  const ws = await connectPipeWebSocket(base, { host, port: 443, secure: true, path: '/' });
  const result = {
    host,
    versionSeen: false,
    loginSent: false,
    loginSuccess: false,
    playPackets: 0,
    playBytes: 0,
    disconnectText: '',
    loginAt: 0,
    firstPlayAt: 0,
    lastPlayAt: 0,
    loginSuccessAt: 0,
    messages: 0,
  };
  let stage = 0;
  ws.binaryType = 'nodebuffer';
  ws.on('message', (raw) => {
    const data = Buffer.from(raw);
    result.messages += 1;
    if (stage === 0 && data[0] === 0x02) {
      result.versionSeen = true;
      stage = 1;
      ws.send(eaglercraftLogin('PipeTest', host));
      result.loginSent = true;
      result.loginAt = Date.now();
      return;
    }
    if (stage === 1 && data[0] === 0x05) {
      stage = 2;
      ws.send(Buffer.from([8]));
      return;
    }
    if (stage === 2 && data[0] === 0x09) {
      stage = 3;
      result.loginSuccess = true;
      result.loginSuccessAt = Date.now();
      return;
    }
    if (data[0] === 0xff && stage < 3) {
      result.disconnectText = data.toString('utf8').replace(/[^\x20-\x7e\n]/g, ' ');
      stage = 4;
      return;
    }
    if (stage === 3) {
      result.playPackets += 1;
      result.playBytes += data.length;
      const now = Date.now();
      if (!result.firstPlayAt) result.firstPlayAt = now;
      result.lastPlayAt = now;
    }
  });
  await waitForWsOpen(ws, 20000);
  ws.send(eaglercraftHandshake('PipeTest'));

  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    if (result.disconnectText) break;
    if (result.loginSuccess && result.playBytes >= 80000) break;
    if (result.loginSuccess && result.lastPlayAt && Date.now() - result.lastPlayAt > 4000) break;
    await delay(50);
  }
  if (label === 'tuff') {
    // Let the first play burst settle if it is still arriving.
    await delay(200);
  }
  const elapsed = result.playBytes > 0 ? Math.max(0.001, (result.lastPlayAt - result.firstPlayAt) / 1000) : 0;
  result.seconds = elapsed;
  result.bytesPerSecond = elapsed > 0 ? Math.round(result.playBytes / elapsed) : 0;
  try {
    ws.terminate();
  } catch {
    /* ignore */
  }
  if (ws.pipeChannel) await ws.pipeChannel.close().catch(() => {});
  return result;
}

module.exports = { runEaglercraftPipeSession };
