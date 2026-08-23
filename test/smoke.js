'use strict';

const { spawn } = require('child_process');
const http = require('http');
const WebSocket = require('ws');

const PORT = 8093;

function checkStatic() {
  return new Promise((resolve, reject) => {
    http.get(`http://localhost:${PORT}/`, res => {
      res.resume();
      res.statusCode === 200 ? resolve() : reject(new Error('HTTP ' + res.statusCode));
    }).on('error', reject);
  });
}

const child = spawn(process.execPath, ['server/server.js'], {
  env: { ...process.env, PORT: String(PORT) },
  stdio: 'inherit'
});

let finished = false;
let inputTimer = null;
let shotTimer = null;

function finish(ok, label) {
  if (finished) return;
  finished = true;
  if (inputTimer) clearInterval(inputTimer);
  if (shotTimer) clearInterval(shotTimer);
  child.kill();
  console.log((ok ? 'PASS' : 'FAIL') + (label ? ': ' + label : ''));
  process.exit(ok ? 0 : 1);
}

setTimeout(() => finish(false, 'timeout'), 20000);

const PROPS = [
  [0, 0, 6, 6, 1.1],
  [-10, -10, 2.4, 2.4, 2.2],
  [10, -10, 2.4, 2.4, 2.2],
  [-10, 10, 2.4, 2.4, 2.2],
  [10, 10, 2.4, 2.4, 2.2],
  [0, -14, 8, 1.2, 2.4],
  [0, 14, 8, 1.2, 2.4],
  [-19, 0, 1.2, 9, 2.4],
  [19, 0, 1.2, 9, 2.4],
  [-14, -20, 2, 2, 1.1],
  [14, -20, 2, 2, 1.1],
  [-14, 20, 2, 2, 1.1],
  [14, 20, 2, 2, 1.1]
];

function lineBlocked(ax, az, bx, bz) {
  const dx = bx - ax;
  const dz = bz - az;
  const steps = Math.max(4, Math.ceil(Math.hypot(dx, dz) * 2));
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    const x = ax + dx * t;
    const z = az + dz * t;
    for (const b of PROPS) {
      if (b[4] < 1.3) continue;
      if (Math.abs(x - b[0]) < b[2] / 2 + 0.35 && Math.abs(z - b[1]) < b[3] / 2 + 0.35) return true;
    }
  }
  return false;
}

function findClearSpot(bx, bz) {
  for (const r of [13, 16, 19, 22]) {
    for (let a = 0; a < 16; a++) {
      const ang = (a / 16) * Math.PI * 2;
      const sx = +(bx + Math.cos(ang) * r).toFixed(2);
      const sz = +(bz + Math.sin(ang) * r).toFixed(2);
      if (Math.abs(sx) > 26 || Math.abs(sz) > 26) continue;
      if (!lineBlocked(sx, sz, bx, bz)) return { x: sx, z: sz };
    }
  }
  return null;
}

(async () => {
  await new Promise(r => setTimeout(r, 1200));

  try {
    await checkStatic();
    console.log('static serving OK');
  } catch (e) {
    return finish(false, 'static: ' + e.message);
  }

  const st = {
    a: { id: null, x: null, z: null },
    b: { id: null, x: null, z: null, hp: null, alive: true },
    bv: { id: null, x: null, z: null, hp: null, alive: true },
    phase: 'walk',
    walkStart: 0,
    shotCount: 0,
    shotByB: 0,
    tDeath: 0,
    deathPos: null,
    preRespawnPos: null,
    tRespawn: 0,
    respawnDone: false,
    board: false,
    frozenSamples: [],
    moveTarget: null,
    lastRelocateShots: 0
  };

  const norm = (dx, dz) => {
    const l = Math.hypot(dx, dz) || 1;
    return [dx / l, dz / l];
  };

  function steerTo(target) {
    if (!target || !Number.isFinite(st.a.x)) return;
    const dx = target.x - st.a.x;
    const dz = target.z - st.a.z;
    if (Math.hypot(dx, dz) < 0.8) { st.moveTarget = null; return; }
    const [ux, uz] = norm(dx, dz);
    wsA.send(JSON.stringify({
      type: 'input',
      keys: { w: true },
      ry: +Math.atan2(-ux, -uz).toFixed(3)
    }));
  }

  const wsA = new WebSocket(`ws://localhost:${PORT}`);
  const wsB = new WebSocket(`ws://localhost:${PORT}`);
  wsA.on('error', e => finish(false, 'wsA: ' + e.message));
  wsB.on('error', e => finish(false, 'wsB: ' + e.message));

  wsA.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'init') {
      st.a.id = msg.id;
      st.walkStart = Date.now();
      console.log('A init, id=' + msg.id);
      return;
    }

    if (msg.type === 'snapshot') {
      for (const p of msg.players) {
        if (p.id === st.a.id) { st.a.x = p.x; st.a.z = p.z; }
        if (st.b.id && p.id === st.b.id) {
          st.b.x = p.x; st.b.z = p.z; st.b.hp = p.hp; st.b.alive = p.alive;
          if (st.deathPos && !p.alive && st.frozenSamples.length < 6) {
            st.frozenSamples.push({ x: p.x, z: p.z, hp: p.hp });
          }
        }
      }
      if (Array.isArray(msg.board) && msg.board.length >= 2 && st.a.id && st.b.id) {
        const ba = msg.board.find(e => e.id === st.a.id);
        const bb = msg.board.find(e => e.id === st.b.id);
        if (ba && bb && ba.k === 1 && ba.d === 0 && bb.k === 0 && bb.d === 1) st.board = true;
      }
      if (st.phase === 'walk' && st.a.x !== null && st.b.x !== null) {
        const dx = st.b.x - st.a.x;
        const dz = st.b.z - st.a.z;
        const dist = Math.hypot(dx, dz);
        if (dist <= 18 || Date.now() - st.walkStart > 7000) {
          st.phase = 'shoot';
          console.log('in range (' + dist.toFixed(1) + 'm), firing');
          if (inputTimer) clearInterval(inputTimer);
          inputTimer = setInterval(() => {
            wsA.send(JSON.stringify({ type: 'input', keys: st.moveTarget ? { w: true } : {}, ry: 0 }));
          }, 100);
          steerTo(st.moveTarget);
          shotTimer = setInterval(() => {
            if (st.a.x === null || st.b.x === null || st.b.alive === false) return;
            if (st.shotCount - (st.lastRelocateShots || 0) >= 6 && lineBlocked(st.a.x, st.a.z, st.b.x, st.b.z)) {
              st.lastRelocateShots = st.shotCount;
              const spot = findClearSpot(st.b.x, st.b.z);
              if (spot) { st.moveTarget = spot; console.log('relocating to clear line'); }
              return;
            }
            const [ux, uz] = norm(st.b.x - st.a.x, st.b.z - st.a.z);
            wsA.send(JSON.stringify({
              type: 'shoot',
              origin: [+st.a.x.toFixed(3), 1.7, +st.a.z.toFixed(3)],
              dir: [+ux.toFixed(3), 0, +uz.toFixed(3)]
            }));
          }, 600);
        } else {
          const [ux, uz] = norm(dx, dz);
          const ry = Math.atan2(-ux, -uz);
          wsA.send(JSON.stringify({ type: 'input', keys: { w: true }, ry: +ry.toFixed(3) }));
        }
      }
      return;
    }

    if (msg.type === 'shot') {
      if (msg.by === st.a.id) st.shotCount++;
      if (msg.by === st.b.id) st.shotByB++;
      return;
    }

    if (msg.type === 'death' && msg.victim === st.b.id) {
      st.tDeath = Date.now();
      st.deathPos = { x: st.b.x, z: st.b.z };
      if (shotTimer) clearInterval(shotTimer);
      console.log('B fragged by A');
      setTimeout(() => {
        wsB.send(JSON.stringify({ type: 'shoot', origin: [0, 1.7, 0], dir: [0, 0, -1] }));
      }, 150);
      return;
    }

    if (msg.type === 'respawn' && msg.id === st.b.id) {
      st.tRespawn = Date.now();
      st.preRespawnPos = { x: st.b.x, z: st.b.z };
      st.respawnDone = true;
      console.log('B respawned after ' + (st.tRespawn - st.tDeath) + 'ms');
      return;
    }
  });

  wsB.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }

    if (msg.type === 'init') {
      st.bv.id = msg.id;
      st.b.id = msg.id;
      console.log('B init, id=' + msg.id);
      return;
    }

    if (msg.type === 'snapshot') {
      for (const p of msg.players) {
        if (p.id === st.bv.id) { st.bv.x = p.x; st.bv.z = p.z; st.bv.hp = p.hp; st.bv.alive = p.alive; }
      }
      if (!(st.respawnDone && Date.now() - st.tRespawn > 150)) return;

      const delay = st.tRespawn - st.tDeath;
      const frozenErr = st.preRespawnPos && st.deathPos
        ? Math.hypot(st.preRespawnPos.x - st.deathPos.x, st.preRespawnPos.z - st.deathPos.z)
        : 999;
      const newPosDelta = st.deathPos
        ? Math.hypot(st.bv.x - st.deathPos.x, st.bv.z - st.deathPos.z)
        : 0;
      const ok =
        st.shotCount >= 4 &&
        st.shotByB === 0 &&
        delay >= 2800 &&
        delay < 6000 &&
        frozenErr < 0.05 &&
        newPosDelta > 0.5 &&
        st.board === true &&
        st.bv.alive === true &&
        st.bv.hp === 100;

      console.log(
        'shots=' + st.shotCount + '(>=4)' +
        ' bShotsWhileDead=' + st.shotByB + '(=0)' +
        ' respawnDelay=' + delay + 'ms(3000±)' +
        ' frozenErr=' + frozenErr.toFixed(3) + 'm' +
        ' newPosDelta=' + newPosDelta.toFixed(1) + 'm' +
        ' alive=' + st.b.alive +
        ' hp=' + st.b.hp +
        ' scoreboard=' + st.board
      );
      finish(ok, ok ? 'freeze-respawn + K/D scoreboard verified end-to-end' : 'see metrics above');
    }
  });
})().catch(e => finish(false, e.message));
