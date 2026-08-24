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
  2: { name: 'DMR', cd: 1000, mag: 5, reloadMs: 2000, bodyDmg: 105, headDmg: 150, fallStart: 50, fallEnd: 50, fallMin: 1 },
  5: { name: 'SHOTGUN', cd: 950, mag: 6, reloadMs: 2200, bodyDmg: 13, headDmg: 20, pellets: 8, spread: 0.11, range: 18, hitBody: 1.05, hitHead: 0.3, fallStart: 7, fallEnd: 16, fallMin: 0.35 }
};
const RESPAWN_DELAY_MS = 3000;
const WIN_KILLS = 15;
const WIN_BREAK_MS = 6000;
const PICKUP_INTERVAL_MS = 15000;
const MAX_PICKUPS = 4;
const DJ_DURATION_MS = 5000;
const SPEED_DURATION_MS = 20000;
const SHIELD_DURATION_MS = 15000;
const SPAWN_PROTECT_MS = 2000;

const MAP_LAYOUTS = {
  1: [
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
  ],
  2: [
    [0, 0, 3, 3, 4],
    [-12, -6, 5, 1.2, 2.4],
    [12, 6, 5, 1.2, 2.4],
    [-6, 12, 1.2, 5, 2.4],
    [6, -12, 1.2, 5, 2.4],
    [-16, -16, 3, 3, 1.1],
    [16, -16, 3, 3, 1.1],
    [-16, 16, 3, 3, 1.1],
    [16, 16, 3, 3, 1.1],
    [-20, 0, 1.2, 8, 2.2],
    [20, 0, 1.2, 8, 2.2],
    [0, -20, 10, 1.2, 2.2],
    [0, 20, 10, 1.2, 2.2]
  ]
};

function rayAABB(o, d, b) {
  const minX = b[0] - b[2] / 2;
  const maxX = b[0] + b[2] / 2;
  const minZ = b[1] - b[3] / 2;
  const maxZ = b[1] + b[3] / 2;
  const invX = 1 / (d[0] || 1e-9);
  const invZ = 1 / (d[2] || 1e-9);
  const invY = 1 / (d[1] || 1e-9);
  const tx1 = (minX - o[0]) * invX;
  const tx2 = (maxX - o[0]) * invX;
  const tz1 = (minZ - o[2]) * invZ;
  const tz2 = (maxZ - o[2]) * invZ;
  const ty1 = (0 - o[1]) * invY;
  const ty2 = (b[4] - o[1]) * invY;
  const tMin = Math.max(Math.min(tx1, tx2), Math.min(tz1, tz2), Math.min(ty1, ty2));
  const tMax = Math.min(Math.max(tx1, tx2), Math.max(tz1, tz2), Math.max(ty1, ty2));
  if (tMax < 0 || tMin > tMax) return Infinity;
  return tMin > 0.001 ? tMin : Infinity;
}

function propWallDist(origin, dir, maxDist, props) {
  let best = maxDist;
  for (const b of props) {
    const t = rayAABB(origin, dir, b);
    if (t >= 0 && t < best) best = t;
  }
  return best;
}

const PICKUP_TYPES = ['doublejump', 'grenade', 'smoke', 'health', 'speed', 'shield', 'ammo'];
const PU_LABELS = {
  doublejump: 'DOUBLE JUMP',
  grenade: 'GRENADE',
  smoke: 'SMOKE',
  health: 'HEALTH',
  speed: 'SPEED BOOST',
  shield: 'SHIELD',
  ammo: 'AMMO REFILL'
};

const rooms = new Map();

function getRoom(name, props) {
  let r = rooms.get(name);
  if (!r) {
    r = {
      name,
      props: props || MAP_LAYOUTS[1],
      players: new Map(),
      pickups: new Map(),
      projectiles: [],
      smokes: [],
      matchEndsAt: 0,
      nextPickupId: 1,
      nextPickupAt: Date.now() + 10000
    };
    rooms.set(name, r);
  }
  r.broadcast = msg => broadcast(r, msg);
  return r;
}

function broadcast(room, msg) {
  const data = typeof msg === 'string' ? msg : JSON.stringify(msg);
  for (const p of room.players.values()) {
    if (p.ws && p.ws.readyState === 1) p.ws.send(data);
  }
}

function addBots(room, n, diff) {
  for (let i = 0; i < n; i++) {
    const id = 'b' + ++nextId;
    const s = randomSpawn();
    const bot = {
      id,
      ws: null,
      isBot: true,
      diff: diff === 'easy' || diff === 'hard' ? diff : 'normal',
      name: 'BOT-' + (i + 1),
      x: s.x,
      y: 1.7,
      z: s.z,
      ry: s.ry,
      pt: 0,
      sm: 1,
      keys: { w: false, a: false, s: false, d: false },
      hp: MAX_HP,
      alive: true,
      kills: 0,
      deaths: 0,
      deadUntil: 0,
      spawnUntil: Date.now() + SPAWN_PROTECT_MS,
      mag: { 1: WEAPONS[1].mag, 2: WEAPONS[2].mag, 5: WEAPONS[5].mag },
      reload: null,
      djUntil: 0,
      speedUntil: 0,
      shieldUntil: 0,
      nades: 0,
      smokes: 0,
      lastShot: 0,
      nextThink: 0,
      strafeSeed: Math.random() * 100
    };
    room.players.set(id, bot);
  }
}

function updateBot(bot, room, dt, now) {
  if (!bot.alive || room.matchEndsAt) return;
  const diffCfg = {
    easy: { err: 0.09, thinkMin: 900, thinkRnd: 1200, sm: 0.85 },
    normal: { err: 0.05, thinkMin: 650, thinkRnd: 850, sm: 1 },
    hard: { err: 0.025, thinkMin: 380, thinkRnd: 550, sm: 1.18 }
  }[bot.diff || 'normal'];
  let target = null;
  let bestD = Infinity;
  for (const other of room.players.values()) {
    if (other === bot || !other.alive) continue;
    if (Date.now() < other.spawnUntil) continue;
    const d = Math.hypot(other.x - bot.x, other.z - bot.z);
    if (d < bestD) {
      bestD = d;
      target = other;
    }
  }
  if (!target) {
    bot.keys.w = false;
    return;
  }
  const dx = target.x - bot.x;
  const dz = target.z - bot.z;
  const dist = Math.hypot(dx, dz) || 1;
  const wantYaw = Math.atan2(-dx / dist, -dz / dist);
  let dYaw = wantYaw - bot.ry;
  while (dYaw > Math.PI) dYaw -= Math.PI * 2;
  while (dYaw < -Math.PI) dYaw += Math.PI * 2;
  bot.ry += clamp(dYaw, -3.2 * dt, 3.2 * dt);

  bot.sm = diffCfg.sm;
  bot.keys.w = dist > 11;
  bot.keys.s = dist < 5;
  bot.keys.a = false;
  bot.keys.d = Math.sin(now * 0.0011 + bot.strafeSeed) > 0;

  if (now >= (bot.nextThink || 0)) {
    bot.nextThink = now + diffCfg.thinkMin + Math.random() * diffCfg.thinkRnd;
    bot.weaponSlot = dist < 9 ? 5 : 1;
    if (dYaw > -0.22 && dYaw < 0.22 && dist < 42) {
      let dir = normalize3([dx / dist + (Math.random() - 0.5) * diffCfg.err, (Math.random() - 0.5) * diffCfg.err * 0.5, dz / dist + (Math.random() - 0.5) * diffCfg.err]);
      if (dir && propWallDist([bot.x, bot.y, bot.z], dir, dist, room.props) >= dist - 0.2) {
        handleShoot(bot, { slot: bot.weaponSlot || 1, origin: [round2(bot.x), round2(bot.y), round2(bot.z)], dir }, room);
      }
    }
  }
}

const app = express();
app.use(express.static(path.join(__dirname, '..', 'public')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server });
wss.on('error', err => console.error('[ws error]', err.message || err));

let nextId = 1;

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
  let mult = player.sm || 1;
  if (player.speedUntil && Date.now() < player.speedUntil) mult *= 1.35;
  const spd = PLAYER_SPEED * mult;
  player.x = clamp(player.x + dx * spd * dt, -MOVE_LIMIT, MOVE_LIMIT);
  player.z = clamp(player.z + dz * spd * dt, -MOVE_LIMIT, MOVE_LIMIT);
}

function killPlayer(victim, killerId, room) {
  victim.alive = false;
  victim.hp = 0;
  victim.deaths++;
  victim.deadUntil = Date.now() + RESPAWN_DELAY_MS;
  victim.spawnUntil = 0;
  const killer = room.players.get(killerId);
  let streak = 0;
  if (killer && killer.id !== victim.id) {
    killer.kills++;
    killer.streak = (killer.streak || 0) + 1;
    streak = killer.streak;
  }
  victim.streak = 0;
  room.broadcast({
    type: 'death',
    victim: victim.id,
    killer: killerId,
    streak,
    respawnMs: RESPAWN_DELAY_MS
  });
  if (killer && killer.kills >= WIN_KILLS && !room.matchEndsAt) {
    room.matchEndsAt = Date.now() + WIN_BREAK_MS;
    room.broadcast({ type: 'win', winner: killer.id });
  }
}

function resetMatch(room) {
  room.matchEndsAt = 0;
  for (const p of room.players.values()) {
    p.kills = 0;
    p.deaths = 0;
    p.hp = MAX_HP;
    p.alive = true;
    p.spawnUntil = 0;
    const s = randomSpawn();
    p.x = s.x;
    p.z = s.z;
    p.ry = s.ry;
    p.mag = { 1: WEAPONS[1].mag, 2: WEAPONS[2].mag, 5: WEAPONS[5].mag };
    p.reload = null;
    p.djUntil = 0;
    p.nades = 0;
    p.smokes = 0;
    room.broadcast({ type: 'respawn', id: p.id, x: p.x, z: p.z, ry: p.ry });
  }
  room.broadcast({ type: 'reset' });
}

function handleShoot(player, msg, room) {
  if (!player.alive || room.matchEndsAt) return;

  const slot = WEAPONS[msg.slot] ? msg.slot : 1;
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
  player.spawnUntil = 0;

  const pellets = weapon.pellets || 1;
  const RANGE = weapon.range ?? SHOOT_RANGE;
  const hitR = weapon.hitBody ?? 0.65;
  const hitH = weapon.hitHead ?? 0.19;
  const hitAcc = new Map();
  const rightX = -dir[2];
  const rightZ = dir[0];
  let wallT = propWallDist(origin, dir, RANGE, room.props);

  for (let i = 0; i < pellets; i++) {
    let pd = dir;
    if (pellets > 1) {
      const spreadA = (i / (pellets - 1) - 0.5) * weapon.spread * 2 + (Math.random() - 0.5) * weapon.spread * 0.25;
      const cosA = Math.cos(spreadA);
      const sinA = Math.sin(spreadA);
      const jy = (Math.random() - 0.5) * weapon.spread * 0.5;
      pd = normalize3([
        dir[0] * cosA + rightX * sinA,
        dir[1] + jy,
        dir[2] * cosA + rightZ * sinA
      ]);
      if (!pd) continue;
    }

    for (const other of room.players.values()) {
      if (other.id === player.id || !other.alive) continue;
      if (Date.now() < other.spawnUntil) continue;
      const tb = raySphere(origin, pd, other.x, other.y - 0.62, other.z, hitR);
      const th = raySphere(origin, pd, other.x, other.y - 0.22, other.z, hitH);
      let t = -1;
      let isHead = false;
      if (th >= 0 && th <= RANGE) { t = th; isHead = true; }
      if (tb >= 0 && tb <= RANGE && (t < 0 || tb < t)) { t = tb; isHead = false; }
      if (t < 0 || t > Math.min(RANGE, wallT)) continue;
      const acc = hitAcc.get(other.id) || { other, dmg: 0, head: false, t: Infinity };
      acc.dmg += isHead ? weapon.headDmg : weapon.bodyDmg;
      acc.head = acc.head || isHead;
      acc.t = Math.min(acc.t, t);
      hitAcc.set(other.id, acc);
    }
  }

  let victim = null;
  let bestT = Infinity;
  let totalDmg = 0;
  let headshot = false;
  for (const acc of hitAcc.values()) {
    if (acc.t < bestT) {
      bestT = acc.t;
      victim = acc.other;
      totalDmg = acc.dmg;
      headshot = acc.head;
    }
  }

  const endT = Math.min(Number.isFinite(bestT) ? bestT : RANGE, wallT);
  room.broadcast({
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

  let dmg = headshot
    ? weapon.headDmg
    : Math.round(totalDmg * falloff(bestT, weapon));
  if (Date.now() < victim.shieldUntil) dmg = Math.max(1, Math.round(dmg * 0.5));

  victim.hp -= dmg;
  if (victim.hp <= 0) {
    killPlayer(victim, player.id, room);
    return;
  }

  room.broadcast({
    type: 'hit',
    attacker: player.id,
    target: victim.id,
    damage: dmg,
    headshot,
    hp: victim.hp
  });
}

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, 'http://localhost');
  const roomName = (url.searchParams.get('room') || 'global').replace(/[^\w-]/g, '').slice(0, 16) || 'global';
  const mapParam = parseInt(url.searchParams.get('map'), 10);
  const room = getRoom(roomName, MAP_LAYOUTS[mapParam] || MAP_LAYOUTS[1]);
  const diffParam = (url.searchParams.get('diff') || 'normal').toLowerCase();
  const botsParam = parseInt(url.searchParams.get('bots'), 10);
  if (Number.isFinite(botsParam) && botsParam > 0 && room.players.size <= 1 && !room.botsAdded) {
    room.botsAdded = true;
    addBots(room, Math.min(botsParam, 6), diffParam);
  }
  const puParam = url.searchParams.get('putype');
  if (puParam && PICKUP_TYPES.includes(puParam) && !room.forceTypeSet) {
    room.forceType = puParam;
    room.forceTypeSet = true;
  }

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
    sm: 1,
    keys: { w: false, a: false, s: false, d: false },
    hp: MAX_HP,
    alive: true,
    kills: 0,
    deaths: 0,
    deadUntil: 0,
    spawnUntil: Date.now() + SPAWN_PROTECT_MS,
    mag: { 1: WEAPONS[1].mag, 2: WEAPONS[2].mag, 5: WEAPONS[5].mag },
    reload: null,
    djUntil: 0,
    speedUntil: 0,
    shieldUntil: 0,
    nades: 0,
    smokes: 0,
    lastShot: 0
  };
  room.players.set(id, player);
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
      if (Number.isFinite(msg.sm)) player.sm = clamp(msg.sm, 0.4, 1.5);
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
      handleShoot(player, msg, room);
      return;
    }

    if (msg.type === 'reload') {
      if (!player.alive) return;
      const s = WEAPONS[msg.slot] ? msg.slot : 1;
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
      const id = 'j' + room.nextPickupId++;
      const vx = dir[0] * 15;
      const vy = dir[1] * 15 + 4;
      const vz = dir[2] * 15;
      room.projectiles.push({
        id,
        kind,
        owner: player.id,
        x: round2(origin[0] + dir[0] * 0.6),
        y: Math.max(0.35, origin[1]),
        z: round2(origin[2] + dir[2] * 0.6),
        vx, vy, vz,
        born: Date.now()
      });
      room.broadcast({ type: 'proj', id, kind, x: room.projectiles.at(-1).x, y: room.projectiles.at(-1).y, z: room.projectiles.at(-1).z, vx, vy, vz });
      return;
    }
  });

  ws.on('close', () => {
    room.players.delete(id);
    room.broadcast({ type: 'leave', id });
  });
});

function explodeGrenade(p, room) {
  room.broadcast({ type: 'explosion', pid: p.id, x: round2(p.x), y: round2(p.y), z: round2(p.z) });
  if (room.matchEndsAt) return;
  for (const other of room.players.values()) {
    if (!other.alive) continue;
    if (Date.now() < other.spawnUntil) continue;
    const d = Math.hypot(other.x - p.x, other.z - p.z);
    if (d > 6) continue;
    let dmg = Math.round(Math.max(20, 95 * (1 - d / 6)));
    if (Date.now() < other.shieldUntil) dmg = Math.max(1, Math.round(dmg * 0.5));
    other.hp -= dmg;
    if (other.hp <= 0) {
      killPlayer(other, p.owner, room);
    } else {
      room.broadcast({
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

  for (const room of rooms.values()) {
    if (room.matchEndsAt && now >= room.matchEndsAt) resetMatch(room);

    for (const p of room.players.values()) {
      if (!p.alive && now >= p.deadUntil) {
        const spawn = randomSpawn();
        p.alive = true;
        p.hp = MAX_HP;
        p.x = spawn.x;
        p.z = spawn.z;
        p.ry = spawn.ry;
        p.spawnUntil = now + SPAWN_PROTECT_MS;
        p.mag = { 1: WEAPONS[1].mag, 2: WEAPONS[2].mag, 5: WEAPONS[5].mag };
        p.reload = null;
        p.djUntil = 0;
        p.speedUntil = 0;
        p.shieldUntil = 0;
        p.nades = 0;
        p.smokes = 0;
        room.broadcast({ type: 'respawn', id: p.id, x: p.x, z: p.z, ry: p.ry });
      }
      simulate(p, dt);
    }

    for (const p of [...room.players.values()]) {
      if (p.isBot) updateBot(p, room, dt, now);
    }

    if (room.players.size > 0 && now >= room.nextPickupAt) {
      if (room.pickups.size < MAX_PICKUPS) {
        room.nextPickupAt = now + PICKUP_INTERVAL_MS;
        const type = room.forceType || PICKUP_TYPES[Math.floor(Math.random() * PICKUP_TYPES.length)];
        room.forceType = null;
        const lim = ARENA_HALF - 4;
        const u = {
          id: 'u' + room.nextPickupId++,
          type,
          x: round2((Math.random() * 2 - 1) * lim),
          z: round2((Math.random() * 2 - 1) * lim)
        };
        room.pickups.set(u.id, u);
        room.broadcast({ type: 'pickupSpawn', id: u.id, kind: PU_LABELS[type], x: u.x, z: u.z });
      } else {
        room.nextPickupAt = now + 5000;
      }
    }

    if (room.pickups.size > 0) {
      for (const p of room.players.values()) {
        if (!p.alive) continue;
        for (const [uid, u] of room.pickups) {
          if (Math.hypot(p.x - u.x, p.z - u.z) < 1.4) {
            room.pickups.delete(uid);
            let label = PU_LABELS[u.type];
            if (u.type === 'doublejump') { p.djUntil = now + DJ_DURATION_MS; }
            else if (u.type === 'grenade') { p.nades = Math.min(2, p.nades + 1); }
            else if (u.type === 'smoke') { p.smokes = Math.min(2, p.smokes + 1); }
            else if (u.type === 'health') { p.hp = Math.min(MAX_HP, p.hp + 50); label = '+50 HEALTH'; }
            else if (u.type === 'ammo') {
              p.mag = { 1: WEAPONS[1].mag, 2: WEAPONS[2].mag, 5: WEAPONS[5].mag };
              p.reload = null;
              label = 'AMMO REFILL';
            }
            else if (u.type === 'speed') { p.speedUntil = now + SPEED_DURATION_MS; }
            else if (u.type === 'shield') { p.shieldUntil = now + SHIELD_DURATION_MS; }
            room.broadcast({ type: 'pickup', id: uid, player: p.id, kind: label });
            break;
          }
        }
      }
    }

    for (let i = room.projectiles.length - 1; i >= 0; i--) {
      const pr = room.projectiles[i];
      const age = now - pr.born;
      pr.vy -= 22 * dt;
      pr.x += pr.vx * dt;
      pr.y += pr.vy * dt;
      pr.z += pr.vz * dt;
      if (pr.y < 0.15) { pr.y = 0.15; pr.vy *= -0.35; pr.vx *= 0.7; pr.vz *= 0.7; }
      if (pr.x < -MOVE_LIMIT || pr.x > MOVE_LIMIT) { pr.vx *= -0.6; pr.x = clamp(pr.x, -MOVE_LIMIT, MOVE_LIMIT); }
      if (pr.z < -MOVE_LIMIT || pr.z > MOVE_LIMIT) { pr.vz *= -0.6; pr.z = clamp(pr.z, -MOVE_LIMIT, MOVE_LIMIT); }
      if (pr.kind === 'grenade' && age > 1600) {
        explodeGrenade(pr, room);
        room.projectiles.splice(i, 1);
        continue;
      }
      if (pr.kind === 'smoke' && ((pr.y <= 0.25 && Math.abs(pr.vy) < 3) || age > 2500)) {
        const cloud = { id: pr.id, x: round2(pr.x), y: 0.9, z: round2(pr.z), until: Date.now() + 9000 };
        room.smokes.push(cloud);
        room.broadcast({ type: 'smoke', pid: pr.id, id: cloud.id, x: cloud.x, z: cloud.z, until: cloud.until });
        room.projectiles.splice(i, 1);
      }
    }

    for (let i = room.smokes.length - 1; i >= 0; i--) {
      if (now > room.smokes[i].until) room.smokes.splice(i, 1);
    }

    if (room.players.size === 0) continue;

    const list = [];
    for (const p of room.players.values()) {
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
        sp: now < p.spawnUntil,
        dj: Math.max(0, Math.ceil((p.djUntil - now) / 1000)),
        spd: Math.max(0, Math.ceil((p.speedUntil - now) / 1000)),
        shd: Math.max(0, Math.ceil((p.shieldUntil - now) / 1000)),
        nextPu: Math.max(0, Math.ceil((room.nextPickupAt - now) / 1000))
      });
    }
    const board = [...room.players.values()]
      .map(p => ({ id: p.id, n: (p.name || '').slice(0, 16), k: p.kills, d: p.deaths }))
      .sort((a, b) => b.k - a.k || a.d - b.d);

    room.broadcast({
      type: 'snapshot',
      players: list,
      board,
      powerups: [...room.pickups.values()].map(u => ({ id: u.id, type: u.type, x: u.x, z: u.z }))
    });

    if (
      room.players.size === 0 &&
      room.projectiles.length === 0 &&
      room.pickups.size === 0 &&
      room.smokes.length === 0 &&
      !room.matchEndsAt
    ) {
      rooms.delete(room.name);
    }
  }
}, Math.round(1000 / TICK_HZ));

server.listen(PORT, () => {
  console.log(`FpShooter server listening on http://localhost:${PORT}`);
});
