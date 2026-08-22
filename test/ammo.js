'use strict';

const { spawn } = require('child_process');
const WebSocket = require('ws');

const PORT = 8094;

const child = spawn(process.execPath, ['server/server.js'], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: 'ignore'
});

let finished = false;
let fireTimer = null;
function finish(ok, label) {
  if (finished) return;
  finished = true;
  if (fireTimer) clearInterval(fireTimer);
  child.kill();
  console.log((ok ? 'PASS' : 'FAIL') + (label ? ': ' + label : ''));
  process.exit(ok ? 0 : 1);
}

setTimeout(() => finish(false, 'timeout'), 15000);

(async () => {
  await new Promise(r => setTimeout(r, 1200));

  const ws = new WebSocket(`ws://localhost:${PORT}`);
  ws.on('error', e => finish(false, 'ws error: ' + e.message));

  let myId = null;
  let shotTimes = [];

  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'init') {
      myId = msg.id;
      console.log('init OK, id=' + myId);
      fireTimer = setInterval(() => {
        if (shotTimes.length >= 32) {
          const preGap = shotTimes[29] - shotTimes[28];
          const reloadGap = shotTimes[30] - shotTimes[29];
          const ok = reloadGap >= 1400 && reloadGap < 3000 && preGap < 500;
          console.log('accepted shots=' + shotTimes.length);
          console.log('pre-reload cadence=' + Math.round(preGap) + 'ms (fast, auto)');
          console.log('reload gap=' + Math.round(reloadGap) + 'ms (expect ~1630)');
          return finish(ok);
        }
        ws.send(JSON.stringify({
          type: 'shoot',
          slot: 1,
          origin: [0, 1.7, 0],
          dir: [0, 0, -1]
        }));
      }, 130);
      return;
    }

    if (msg.type === 'shot' && msg.by === myId && msg.slot === 1) {
      shotTimes.push(Date.now());
    }
  });
})().catch(e => finish(false, e.message));
