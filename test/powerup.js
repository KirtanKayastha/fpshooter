'use strict';

const { spawn } = require('child_process');
const WebSocket = require('ws');

const PORT = 8096;

const child = spawn(process.execPath, ['server/server.js'], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: 'inherit'
});

let finished = false;
let inputTimer = null;

function finish(ok, label) {
  if (finished) return;
  finished = true;
  if (inputTimer) clearInterval(inputTimer);
  child.kill();
  console.log((ok ? 'PASS' : 'FAIL') + (label ? ': ' + label : ''));
  process.exit(ok ? 0 : 1);
}

setTimeout(() => finish(false, 'timeout'), 60000);

(async () => {
  await new Promise(r => setTimeout(r, 1200));

  const ws = new WebSocket(`ws://localhost:${PORT}/?putype=grenade`);
  ws.on('error', e => finish(false, 'ws error: ' + e.message));

  const st = {
    id: null,
    x: null,
    z: null,
    nades: 0,
    smokes: 0,
    pickedUp: false,
    threw: null,
    sawProj: false,
    sawBoom: false,
    sawSmoke: false
  };

  function sendInput(target) {
    if (!Number.isFinite(st.x) || !target) return;
    const dx = target.x - st.x;
    const dz = target.z - st.z;
    if (Math.hypot(dx, dz) < 1.0) {
      ws.send(JSON.stringify({ type: 'input', keys: {}, ry: 0 }));
      return;
    }
    const l = Math.hypot(dx, dz) || 1;
    const ry = Math.atan2(-dx / l, -dz / l);
    ws.send(JSON.stringify({ type: 'input', keys: { w: true }, ry: +ry.toFixed(3) }));
  }

  inputTimer = setInterval(() => {
    if (ws.readyState === WebSocket.OPEN && st.id && st.targetPu) sendInput(st.targetPu);
  }, 40);

  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'init') {
      st.id = msg.id;
      console.log('init OK, id=' + msg.id);
      return;
    }

    if (msg.type === 'snapshot') {
      for (const p of msg.players) {
        if (p.id !== st.id) continue;
        st.x = p.x;
        st.z = p.z;
        st.nades = p.nades | 0;
        st.smokes = p.smokes | 0;
      }
      const pus = Array.isArray(msg.powerups) ? msg.powerups : [];
      if (pus.length > 0 && !st.targetPu) {
        st.targetPu = pus.reduce((best, u) =>
          !best || Math.hypot(u.x - st.x, u.z - st.z) < Math.hypot(best.x - st.x, best.z - st.z) ? u : best
        , null);
      }
      if (st.pickedUp && !st.threw) {
        if (st.nades > 0) {
          st.threw = 'grenade';
          ws.send(JSON.stringify({
            type: 'throw', kind: 'grenade',
            origin: [st.x, 1.7, st.z], dir: [0, 0.25, -1]
          }));
          console.log('threw grenade');
        } else if (st.smokes > 0) {
          st.threw = 'smoke';
          ws.send(JSON.stringify({
            type: 'throw', kind: 'smoke',
            origin: [st.x, 1.7, st.z], dir: [0, 0.25, -1]
          }));
          console.log('threw smoke');
        }
      }
      return;
    }

    if (msg.type === 'pickup' && msg.player === st.id) {
      if (/GRENADE|SMOKE/.test(msg.kind)) {
        st.pickedUp = true;
        console.log('picked up throwable: ' + msg.kind);
      } else {
        console.log('picked up ' + msg.kind + ', seeking throwable');
        st.targetPu = null;
      }
      return;
    }

    if (msg.type === 'proj') {
      st.sawProj = true;
      console.log('projectile spawned (' + msg.kind + ')');
      return;
    }

    if (msg.type === 'explosion') {
      st.sawBoom = true;
      console.log('explosion broadcast at ' + msg.x + ',' + msg.z);
      return;
    }

    if (msg.type === 'smoke') {
      st.sawSmoke = true;
      console.log('smoke cloud placed at ' + msg.x + ',' + msg.z);
      return;
    }
  });

  const evalTimer = setInterval(() => {
    if (!(st.pickedUp && st.threw)) return;
    const needProj = true;
    const resultOk =
      needProj === st.sawProj &&
      (st.threw === 'grenade' ? st.sawBoom : st.sawSmoke);
    if (!resultOk && Date.now() - (st.throwAt || Date.now()) < 2600) return;
    clearInterval(evalTimer);
    console.log(
      'pickedUp=' + st.pickedUp +
      ' threw=' + st.threw +
      ' proj=' + st.sawProj +
      ' boom=' + st.sawBoom +
      ' smoke=' + st.sawSmoke
    );
    finish(resultOk, 'powerup pickup -> throw -> server physics chain');
  }, 200);
})().catch(e => finish(false, e.message));
