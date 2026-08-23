'use strict';

process.on('uncaughtException', err => {
  console.error('[server error]', err && err.stack ? err.stack : err);
});
process.on('unhandledRejection', err => {
  console.error('[server promise error]', err && err.stack ? err.stack : err);
});

const path = require('path');
const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 8080;
const ARENA_HALF = 30;
const MOVE_LIMIT = ARENA_HALF - 1.2;
const TICK_HZ = 30;
const PLAYER_SPEED = 14;
const SHOOT_RANGE = 50;
const MAX_HP = 100;
const WEAPONS = {
  1: { name: 'RIFLE', cd: 100, mag: 30, reloadMs: 1500, bodyDmg: 24, headDmg: 46, fallStart: 15, fallEnd: 45, fallMin: 0.6 },
  2: { name: 'DMR', cd: 1000, mag: 5, reloadMs: 2000, bodyDmg: 105, headDmg: 150, fallStart: 50, fallEnd: 50, fallMin: 1 }
};
const RESPAWN_DELAY_MS = 3000;
const WIN_KILLS = 15;
const WIN_BREAK_MS = 6000;
let matchEndsAt = 0;
const PICKUP_INTERVAL_MS = 15000;
const MAX_PICKUPS = 4;
const DJ_DURATION_MS = 5000;

let nextPickupId = 1;
let nextPickupAt = Date.now() + 10000;
const pickups = new Map();
const projectiles = [];
const smokes = [];

const app = express();
app.use(express.static(path.join(__dirname, '..', 'public')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });
wss.on('error', err => console.error('[ws error]', err.message || err));

let nextId = 1;
const players = new Map();

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round2 = v => Math.round(v * 100) / 100;

function randomSpawn() {
  const lim = ARENA_HALF - 4;
  return {
    x: round2((Math.random() * 2 - 1) * lim),
    z: round2((Math.random() * 2 - 1) * lim),
    ry: round2(Math.random() * Math.PI * 2)
  };
}

function broadcast(msg) {
  const data = typeof msg === 'string' ? msg : JSON.stringify(msg);
  for (const p of players.values()) {
    if (p.ws.readyState === 1) p.ws.send(data);
  }
}

function readVec3(v) {
  if (!Array.isArray(v) || v.length !== 3) return null;
  if (v.some(n => !Number.isFinite(n))) return null;
  return v.map(Number);
}

function normalize3(v) {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (len === 0) return null;
  return [v[0] / len, v[1] / len, v[2] / len];
}

function raySphere(o, d, cx, cy, cz, r) {
  const lx = cx - o[0];
  const ly = cy - o[1];
  const lz = cz - o[2];
  const tca = lx * d[0] + ly * d[1] + lz * d[2];
  if (tca < 0) return -1;
  const d2 = lx * lx + ly * ly + lz * lz - tca * tca;
  const r2 = r * r;
  if (d2 > r2) return -1;
  return tca - Math.sqrt(r2 - d2);
}

function falloff(dist, w) {
  if (dist <= w.fallStart) return 1;
  const k = Math.min(1, (dist - w.fallStart) / (w.fallEnd - w.fallStart));
  return 1 - k * (1 - w.fallMin);
}

function simulate(player, dt) {
  if (!player.alive) return;
  const fz = (player.keys.w ? 1 : 0) - (player.keys.s ? 1 : 0);
  const sx = (player.keys.d ? 1 : 0) - (player.keys.a ? 1 : 0);
  if (fz === 0 && sx === 0) return;
  let dx = -Math.sin(player.ry) * fz + Math.cos(player.ry) * sx;
  let dz = -Math.cos(player.ry) * fz - Math.sin(player.ry) * sx;
  const len = Math.hypot(dx, dz);
  if (len > 0) {
    dx /= len;
    dz /= len;
  }
  player.x = clamp(player.x + dx * PLAYER_SPEED * dt, -MOVE_LIMIT, MOVE_LIMIT);
  player.z = clamp(player.z + dz * PLAYER_SPEED * dt, -MOVE_LIMIT, MOVE_LIMIT);
}

function killPlayer(victim, killerId) {
  victim.alive = false;
  victim.hp = 0;
  victim.deaths++;
  victim.deadUntil = Date.now() + RESPAWN_DELAY_MS;
  const killer = players.get(killerId);
  if (killer && killer.id !== victim.id) killer.kills++;
  broadcast({
    type: 'death',
    victim: victim.id,
    killer: killerId,
    respawnMs: RESPAWN_DELAY_MS
  });
  if (killer && killer.kills >= WIN_KILLS && !matchEndsAt) {
    matchEndsAt = Date.now() + WIN_BREAK_MS;
    broadcast({ type: 'win', winner: killer.id });
  }
}

function resetMatch() {
  matchEndsAt = 0;
  for (const p of players.values()) {
    p.kills = 0;
    p.deaths = 0;
    p.hp = MAX_HP;
    p.alive = true;
    const s = randomSpawn();
    p.x = s.x;
    p.z = s.z;
    p.ry = s.ry;
    p.mag = { 1: WEAPONS[1].mag, 2: WEAPONS[2].mag };
    p.reload = null;
    p.djUntil = 0;
    p.nades = 0;
    p.smokes = 0;
    broadcast({ type: 'respawn', id: p.id, x: p.x, z: p.z, ry: p.ry });
  }
  broadcast({ type: 'reset' });
}

function handleShoot(player, msg) {
  if (!player.alive || matchEndsAt) return;

  const slot = msg.slot === 2 ? 2 : 1;
  const weapon = WEAPONS[slot];
  const now = Date.now();

  if (player.reload) {
    if (player.reload.slot !== slot) {
      player.reload = null;
    } else if (now < player.reload.readyAt) {
      return;
    } else {
      player.mag[slot] = weapon.mag;
      player.reload = null;
    }
  }

  if (now - player.lastShot < weapon.cd) return;

  const origin = readVec3(msg.origin);
  const rawDir = readVec3(msg.dir);
  if (!origin || !rawDir) return;
  const dir = normalize3(rawDir);
  if (!dir) return;

  if (player.mag[slot] <= 0) {
    player.reload = { slot, readyAt: now + weapon.reloadMs };
    return;
  }

  player.lastShot = now;
  player.mag[slot]--;

  let bestT = Infinity;
  let victim = null;
  let headshot = false;
  for (const other of players.values()) {
    if (other.id === player.id || !other.alive) continue;
    const bodyY = other.y - 0.62;
    const tb = raySphere(origin, dir, other.x, bodyY, other.z, 0.65);
    const headY = other.y - 0.22;
    const th = raySphere(origin, dir, other.x, headY, other.z, 0.19);
    let t = -1;
    let isHead = false;
    if (th >= 0 && th <= SHOOT_RANGE) {
      t = th;
      isHead = true;
    }
    if (tb >= 0 && tb <= SHOOT_RANGE && (t < 0 || tb < t)) {
      t = tb;
      isHead = false;
    }
    if (t >= 0 && t < bestT) {
      bestT = t;
      victim = other;
      headshot = isHead;
    }
  }

  const endT = Number.isFinite(bestT) ? bestT : SHOOT_RANGE;
  broadcast({
    type: 'shot',
    by: player.id,
    slot,
    start: [round2(origin[0]), round2(origin[1]), round2(origin[2])],
    end: [
      round2(origin[0] + dir[0] * endT),
      round2(origin[1] + dir[1] * endT),
      round2(origin[2] + dir[2] * endT)
    ]
  });

  if (!victim) return;

  const dmg = headshot
    ? weapon.headDmg
    : Math.round(weapon.bodyDmg * falloff(bestT, weapon));

  victim.hp -= dmg;
  if (victim.hp <= 0) {
    killPlayer(victim, player.id);
    return;
  }

  broadcast({
    type: 'hit',
    attacker: player.id,
    target: victim.id,
    damage: dmg,
    headshot,
    hp: victim.hp
  });
}

wss.on('connection', ws => {
  const id = 'p' + nextId++;
  const spawn = randomSpawn();
  const player = {
    id,
    ws,
    name: '',
    x: spawn.x,
    y: 1.7,
    z: spawn.z,
    ry: spawn.ry,
    pt: 0,
    keys: { w: false, a: false, s: false, d: false },
    hp: MAX_HP,
    alive: true,
    kills: 0,
    deaths: 0,
    deadUntil: 0,
    mag: { 1: WEAPONS[1].mag, 2: WEAPONS[2].mag },
    reload: null,
    djUntil: 0,
    nades: 0,
    smokes: 0,
    lastShot: 0
  };
  players.set(id, player);
  ws.send(JSON.stringify({ type: 'init', id }));

  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;

    if (msg.type === 'input') {
      if (!player.alive) return;
      if (msg.keys && typeof msg.keys === 'object') {
        player.keys.w = !!msg.keys.w;
        player.keys.a = !!msg.keys.a;
        player.keys.s = !!msg.keys.s;
        player.keys.d = !!msg.keys.d;
      }
      if (Number.isFinite(msg.y)) player.y = clamp(msg.y, 0.8, 2.6);
      if (Number.isFinite(msg.ry)) player.ry = msg.ry;
      if (Number.isFinite(msg.pt)) player.pt = clamp(msg.pt, -1.5, 1.5);
      return;
    }

    if (msg.type === 'name') {
      const n = String(msg.name == null ? '' : msg.name)
        .replace(/[^\w \-']/g, '')
        .trim()
        .slice(0, 16);
      if (n) player.name = n;
      return;
    }

    if (msg.type === 'shoot') {
      handleShoot(player, msg);
      return;
    }

    if (msg.type === 'reload') {
      if (!player.alive) return;
      const s = msg.slot === 2 ? 2 : 1;
      const w = WEAPONS[s];
      if (player.mag[s] >= w.mag) return;
      if (player.reload && Date.now() < player.reload.readyAt) return;
      player.reload = { slot: s, readyAt: Date.now() + w.reloadMs };
      return;
    }

    if (msg.type === 'throw') {
      if (!player.alive) return;
      const kind = msg.kind === 'smoke' ? 'smoke' : 'grenade';
      const countKey = kind === 'smoke' ? 'smokes' : 'nades';
      if ((player[countKey] || 0) <= 0) return;
      const origin = readVec3(msg.origin);
      const rawDir = readVec3(msg.dir);
      if (!origin || !rawDir) return;
      const dir = normalize3(rawDir);
      if (!dir) return;
      player[countKey]--;
      const id = 'j' + nextPickupId++;
      const vx = dir[0] * 15;
      const vy = dir[1] * 15 + 4;
      const vz = dir[2] * 15;
      projectiles.push({
        id,
        kind,
        owner: player.id,
        x: round2(origin[0] + dir[0] * 0.6),
        y: Math.max(0.35, origin[1]),
        z: round2(origin[2] + dir[2] * 0.6),
        vx, vy, vz,
        born: Date.now()
      });
      broadcast({ type: 'proj', id, kind, x: projectiles.at(-1).x, y: projectiles.at(-1).y, z: projectiles.at(-1).z, vx, vy, vz });
      return;
    }
  });

  ws.on('close', () => {
    players.delete(id);
    broadcast({ type: 'leave', id });
  });
});

function explodeGrenade(p) {
  broadcast({ type: 'explosion', pid: p.id, x: round2(p.x), y: round2(p.y), z: round2(p.z) });
  if (matchEndsAt) return;
  for (const other of players.values()) {
    if (!other.alive) continue;
    const d = Math.hypot(other.x - p.x, other.z - p.z);
    if (d > 6) continue;
    const dmg = Math.round(Math.max(20, 95 * (1 - d / 6)));
    other.hp -= dmg;
    if (other.hp <= 0) {
      killPlayer(other, p.owner);
    } else {
      broadcast({
        type: 'hit',
        attacker: p.owner,
        target: other.id,
        damage: dmg,
        headshot: false,
        hp: other.hp
      });
    }
  }
}

let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = Math.min((now - lastTick) / 1000, 0.1);
  lastTick = now;

  if (matchEndsAt && now >= matchEndsAt) resetMatch();

  for (const p of players.values()) {
    if (!p.alive && now >= p.deadUntil) {
      const spawn = randomSpawn();
      p.alive = true;
      p.hp = MAX_HP;
      p.x = spawn.x;
      p.z = spawn.z;
      p.ry = spawn.ry;
      p.mag = { 1: WEAPONS[1].mag, 2: WEAPONS[2].mag };
      p.reload = null;
      p.djUntil = 0;
      p.nades = 0;
      p.smokes = 0;
      broadcast({ type: 'respawn', id: p.id, x: p.x, z: p.z, ry: p.ry });
    }
    simulate(p, dt);
  }

  if (players.size > 0 && now >= nextPickupAt) {
    if (pickups.size < MAX_PICKUPS) {
      nextPickupAt = now + PICKUP_INTERVAL_MS;
      const types = ['doublejump', 'grenade', 'smoke'];
      const type = types[Math.floor(Math.random() * types.length)];
      const lim = ARENA_HALF - 4;
      const u = {
        id: 'u' + nextPickupId++,
        type,
        x: round2((Math.random() * 2 - 1) * lim),
        z: round2((Math.random() * 2 - 1) * lim)
      };
      pickups.set(u.id, u);
      broadcast({ type: 'pickupSpawn', id: u.id, kind: u.type, x: u.x, z: u.z });
    } else {
      nextPickupAt = now + 5000;
    }
  }

  if (pickups.size > 0) {
    for (const p of players.values()) {
      if (!p.alive) continue;
      for (const [uid, u] of pickups) {
        if (Math.hypot(p.x - u.x, p.z - u.z) < 1.4) {
          pickups.delete(uid);
          let label = u.type.toUpperCase();
          if (u.type === 'doublejump') { p.djUntil = now + DJ_DURATION_MS; label = 'DOUBLE JUMP'; }
          else if (u.type === 'grenade') { p.nades = Math.min(2, p.nades + 1); label = 'GRENADE'; }
          else { p.smokes = Math.min(2, p.smokes + 1); label = 'SMOKE'; }
          broadcast({ type: 'pickup', id: uid, player: p.id, kind: label });
          break;
        }
      }
    }
  }

  for (let i = projectiles.length - 1; i >= 0; i--) {
    const pr = projectiles[i];
    const age = now - pr.born;
    pr.vy -= 22 * dt;
    pr.x += pr.vx * dt;
    pr.y += pr.vy * dt;
    pr.z += pr.vz * dt;
    if (pr.y < 0.15) { pr.y = 0.15; pr.vy *= -0.35; pr.vx *= 0.7; pr.vz *= 0.7; }
    if (pr.x < -MOVE_LIMIT || pr.x > MOVE_LIMIT) { pr.vx *= -0.6; pr.x = clamp(pr.x, -MOVE_LIMIT, MOVE_LIMIT); }
    if (pr.z < -MOVE_LIMIT || pr.z > MOVE_LIMIT) { pr.vz *= -0.6; pr.z = clamp(pr.z, -MOVE_LIMIT, MOVE_LIMIT); }
    if (pr.kind === 'grenade' && age > 1600) {
      explodeGrenade(pr);
      projectiles.splice(i, 1);
      continue;
    }
    if (pr.kind === 'smoke' && ((pr.y <= 0.25 && Math.abs(pr.vy) < 3) || age > 2500)) {
      const cloud = { id: pr.id, x: round2(pr.x), y: 0.9, z: round2(pr.z), until: Date.now() + 9000 };
      smokes.push(cloud);
      broadcast({ type: 'smoke', pid: pr.id, id: cloud.id, x: cloud.x, z: cloud.z, until: cloud.until });
      projectiles.splice(i, 1);
    }
  }

  for (let i = smokes.length - 1; i >= 0; i--) {
    if (now > smokes[i].until) smokes.splice(i, 1);
  }

  const list = [];
  for (const p of players.values()) {
    list.push({
      id: p.id,
      x: round2(p.x),
      y: p.y,
      z: round2(p.z),
      ry: round2(p.ry),
      pt: round2(p.pt ?? 0),
      hp: p.hp,
      alive: p.alive,
      k: p.kills,
      d: p.deaths,
      n: (p.name || '').slice(0, 16),
      nades: p.nades | 0,
      smokes: p.smokes | 0,
      dj: Math.max(0, Math.ceil((p.djUntil - now) / 1000)),
      nextPu: Math.max(0, Math.ceil((nextPickupAt - now) / 1000))
    });
  }
  const board = [...players.values()]
    .map(p => ({ id: p.id, n: (p.name || '').slice(0, 16), k: p.kills, d: p.deaths }))
    .sort((a, b) => b.k - a.k || a.d - b.d);

  broadcast({
    type: 'snapshot',
    players: list,
    board,
    powerups: [...pickups.values()].map(u => ({ id: u.id, type: u.type, x: u.x, z: u.z }))
  });
}, Math.round(1000 / TICK_HZ));

server.listen(PORT, () => {
  console.log(`FpShooter server listening on http://localhost:${PORT}`);
});
