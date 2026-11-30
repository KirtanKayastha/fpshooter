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
const ProjectilePhysics = require('../public/js/projectile');
const Arena = require('../public/js/arena');
const Grapple = require('../public/js/grapple');
const config = require('../public/js/game-config');
const Maps = require('../public/js/maps');
const loadArenaWorld = require('./arena-world');
const nextWaypoint = require('./bot-navigation');
const G = config.grapple;

const PORT = process.env.PORT || 8080;
const TICK_HZ = 30;
const READY_TIMEOUT_MS = Math.max(1000, Math.min(300000, Number(process.env.MAP_READY_TIMEOUT_MS) || 90000));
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

function getRoom(key, name, map) {
  if (rooms.has(key)) return rooms.get(key);
  const room = {
    key, name, map, world: null, members: new Set(), botCount: 0,
    players: new Map(), pickups: new Map(), projectiles: [], smokes: [],
    matchEndsAt: 0, nextPickupId: 1, nextPickupAt: 0,
    broadcast: msg => broadcast(room, msg)
  };
  // Claim the room synchronously, before any competing join can start another map load.
  rooms.set(key, room);
  room.ready = loadArenaWorld(map).catch(async err => {
    if (map === Maps.list[0]) throw err;
    console.warn(`[maps] ${map.id} collision unavailable: ${err.message}`);
    const fallback = Maps.list[0];
    const world = await loadArenaWorld(fallback);
    room.map = fallback;
    room.warning = `${map.name} collision unavailable. Using ${fallback.name}.`;
    return world;
  }).then(world => { room.world = world; });
  return room;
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
    const bot = {
      id,
      ws: null,
      isBot: true,
      diff: diff === 'easy' || diff === 'hard' ? diff : 'normal',
      name: 'BOT-' + (i + 1),
      kills: 0,
      deaths: 0,
      nextThink: 0,
      strafeSeed: Math.random() * 100
    };
    spawnPlayer(bot, room);
    room.players.set(id, bot);
    room.botCount++;
  }
}

function incoming(target, room) {
  for (const p of room.players.values()) if (p.alive && p.hook?.phase === 'enemy' && p.hook.target === target.id) return p;
  return null;
}

function updateBot(bot, room, dt, now) {
  if (!bot.alive || room.matchEndsAt) return;
  const diffCfg = {
    easy: { err: 0.09, thinkMin: 900, thinkRnd: 1200, sm: 0.85 },
    normal: { err: 0.05, thinkMin: 650, thinkRnd: 850, sm: 1 },
    hard: { err: 0.025, thinkMin: 380, thinkRnd: 550, sm: 1.18 }
  }[bot.diff || 'normal'];
  const threat = incoming(bot, room);
  const revenge = now < bot.retaliateUntil ? room.players.get(bot.retaliateId) : null;
  let target = threat || (revenge?.alive ? revenge : null);
  let bestD = Infinity;
  if (!target) for (const other of room.players.values()) {
    if (other === bot || !other.alive) continue;
    if (now < other.spawnUntil) continue;
    const d = Math.hypot(other.x - bot.x, other.z - bot.z);
    if (d < bestD) {
      bestD = d;
      target = other;
    }
  }
  bot.sm = diffCfg.sm;
  const waypoint = !threat && nextWaypoint(bot, target, room.map, room.world, now);
  if (waypoint) {
    bot.ry = Math.atan2(bot.x - waypoint[0], bot.z - waypoint[2]);
    bot.pt = 0;
    bot.keys.w = true;
    bot.keys.s = bot.keys.a = bot.keys.d = false;
    return;
  }
  if (!target) {
    bot.keys.w = bot.keys.s = bot.keys.a = bot.keys.d = false;
    return;
  }
  const dx = target.x - bot.x;
  const dz = target.z - bot.z;
  const dist = Math.hypot(dx, dz) || 1;
  const wantYaw = Math.atan2(-dx / dist, -dz / dist);
  let dYaw = wantYaw - bot.ry;
  while (dYaw > Math.PI) dYaw -= Math.PI * 2;
  while (dYaw < -Math.PI) dYaw += Math.PI * 2;
  if (!threat) bot.ry += clamp(dYaw, -3.2 * dt, 3.2 * dt);

  bot.keys.w = dist > 11;
  bot.keys.s = dist < 5;
  bot.keys.a = false;
  bot.keys.d = Math.sin(now * 0.0011 + bot.strafeSeed) > 0;

  if (now >= (bot.nextThink || 0)) {
    bot.nextThink = now + diffCfg.thinkMin + Math.random() * diffCfg.thinkRnd;
    bot.weaponSlot = dist < 9 ? 5 : 1;
    if (dYaw > -0.22 && dYaw < 0.22 && dist < 42) {
      const aimY = target.y - 0.48 - bot.y;
      const dir = normalize3([dx / dist + (Math.random() - 0.5) * diffCfg.err,
        aimY / dist + (Math.random() - 0.5) * diffCfg.err * 0.5, dz / dist + (Math.random() - 0.5) * diffCfg.err]);
      if (!threat) bot.pt = Math.atan2(aimY, dist);
      const range = Math.hypot(dist, aimY);
      if (dir && room.world.raycast([bot.x, bot.y, bot.z], dir, range) >= range - 0.2) {
        handleShoot(bot, { slot: bot.weaponSlot || 1, dir }, room);
      }
    }
  }
}

const app = express();
const threeBuild = path.dirname(require.resolve('three'));
const vendorCache = { maxAge: '1y', immutable: true };
app.use('/vendor/three-0.165.0/build', express.static(threeBuild, vendorCache));
app.use('/vendor/three-0.165.0/addons', express.static(path.join(threeBuild, '../examples/jsm'), vendorCache));
app.use(express.static(path.join(__dirname, '..', 'public')));
// Optional local motion downloads: a missing take is not an application error.
app.get(/^\/animations\/mixamo\/(Idle|Run|Death)\.fbx$/, (_req, res) => res.set('Cache-Control', 'no-store').status(204).end());

const server = http.createServer(app);
const wss = new WebSocketServer({ server });
wss.on('error', err => console.error('[ws error]', err.message || err));

let nextId = 1;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round2 = v => Math.round(v * 100) / 100;

function spawnPlayer(p, room, now = Date.now()) {
  const { x, z, feetY } = Arena.spawnPoint(room.world);
  Object.assign(p, Arena.playerAt(x, z, feetY), {
    ry: round2(Math.random() * Math.PI * 2), pt: 0, y: feetY + config.eyeHeight, requestedCrouch: 0,
    sprint: false, ads: false, sm: 1, speed: 0, jumpAck: 0,
    hook: null, hookReady: 0, hookUnlock: 0, releaseQueued: false, reel: false, takeReady: 0, retaliateUntil: 0,
    weaponSlot: 1,
    keys: { w: false, a: false, s: false, d: false }, move: null, nav: null,
    alive: true, hp: MAX_HP, deadUntil: 0, spawnUntil: now + SPAWN_PROTECT_MS,
    mag: { 1: WEAPONS[1].mag, 2: WEAPONS[2].mag, 5: WEAPONS[5].mag },
    reload: null, lastShot: 0, djUntil: 0, speedUntil: 0, shieldUntil: 0, nades: 0, smokes: 0
  });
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

function hookEvent(p, room, event, point) {
  room.broadcast({ type: 'hook', id: p.id, event, hook: p.hook, point, velocity: [p.vx,p.vy,p.vz], coasting: p.coasting });
}

function endHook(p, room, reason, now) {
  if (!p.hook) return;
  const point = p.hook.point;
  Grapple.detach(p, reason === 'release'); p.releaseQueued = false; p.reel = false;
  p.hookReady = now + 1000 * G.cooldown;
  p.hookUnlock = now + 1000 * G.inputLock;
  hookEvent(p, room, reason, point);
}

function simulate(p, room, dt, now) {
  if (!p.alive || room.matchEndsAt) return;
  const world = room.world;
  if (p.releaseQueued && now >= p.hookUnlock) endHook(p, room, 'release', now);
  if (p.hook?.target) {
    const reason = Grapple.follow(p, world, room.players.get(p.hook.target));
    if (reason) endHook(p, room, reason, now);
  }
  if (p.hook?.phase === 'flight' && !p.releaseQueued) {
    const event = Grapple.flight(p, world, dt);
    if (event === 'attach') hookEvent(p, room, event, p.hook.anchor);
    if (event === 'blocked') endHook(p, room, 'blocked', now);
  }
  const side = p.move?.side ?? (Number(p.keys.d) - Number(p.keys.a));
  const forward = p.move?.forward ?? (Number(p.keys.w) - Number(p.keys.s));
  const x = p.x, z = p.z;
  const pace = config.movementSpeed(p.sprint && p.grounded && p.weaponSlot !== 3 && p.weaponSlot !== 4,
    Math.max(p.requestedCrouch, p.crouch), p.ads, now < p.speedUntil);
  p.crouch = p.requestedCrouch;
  const result = Grapple.move(p, world, dt, side, forward, p.ry, pace * (p.isBot ? p.sm : 1), p.reel);
  if (result) endHook(p, room, result, now);
  p.y = Arena.eyeHeight(p);
  p.speed = dt > 0 ? Math.hypot(p.x - x, p.z - z) / dt : 0;
}

function killPlayer(victim, killerId, room, method) {
  if (!victim.alive || room.matchEndsAt) return;
  endHook(victim, room, 'reset', Date.now());
  for (const p of room.players.values()) if (p.hook?.target === victim.id) endHook(p, room, 'lost', Date.now());
  victim.alive = false;
  victim.speed = 0;
  victim.hp = 0;
  victim.deaths++;
  victim.deadUntil = Date.now() + RESPAWN_DELAY_MS;
  victim.spawnUntil = 0;
  const killer = room.players.get(killerId);
  let streak = 0;
  if (killer && killer.id !== victim.id) {
    killer.kills++;
    if (method === 'grapple') killer.bonus = (killer.bonus || 0) + G.bonusPoints;
    killer.streak = (killer.streak || 0) + 1;
    streak = killer.streak;
  }
  victim.streak = 0;
  room.broadcast({
    type: 'death',
    victim: victim.id,
    killer: killerId,
    method, bonus: method === 'grapple' ? G.bonusPoints : 0,
    streak,
    respawnMs: RESPAWN_DELAY_MS
  });
  if (killer && killer.kills >= WIN_KILLS && !room.matchEndsAt) {
    room.matchEndsAt = Date.now() + WIN_BREAK_MS;
    for (const p of room.players.values()) endHook(p, room, 'reset', Date.now());
    room.broadcast({ type: 'win', winner: killer.id });
  }
}

function resetMatch(room) {
  room.matchEndsAt = 0;
  for (const p of room.players.values()) {
    p.kills = p.deaths = p.streak = p.bonus = 0;
    spawnPlayer(p, room);
    room.broadcast({ type: 'respawn', id: p.id, x: p.x, z: p.z, feetY: p.feetY, ry: p.ry });
  }
  room.broadcast({ type: 'reset' });
}

function handleShoot(player, msg, room) {
  if (!player.alive || room.matchEndsAt) return;
  const world = room.world;
  const threat = incoming(player, room);
  if (threat && !Grapple.looksAt(player, threat, world)) return;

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

  const origin = [player.x, player.y, player.z];
  const rawDir = readVec3(msg.dir);
  if (!rawDir) return;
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
  const wallT = world.raycast(origin, dir, RANGE);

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

    const pelletLimit = pd === dir ? wallT : world.raycast(origin, pd, RANGE);
    for (const other of room.players.values()) {
      if (other.id === player.id || !other.alive) continue;
      if (Date.now() < other.spawnUntil) continue;
      const tb = raySphere(origin, pd, other.x, other.y - 0.62, other.z, hitR);
      const th = raySphere(origin, pd, other.x, other.y, other.z, hitH);
      let t = -1;
      let isHead = false;
      if (th >= 0 && th <= RANGE) { t = th; isHead = true; }
      if (tb >= 0 && tb <= RANGE && (t < 0 || tb < t)) { t = tb; isHead = false; }
      if (t < 0 || t > pelletLimit) continue;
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
  const roomName = (url.searchParams.get('room') || '').replace(/[^\w-]/g, '').slice(0, 16);
  const requested = Maps.get(url.searchParams.get('map')) || Maps.list[0];
  const room = getRoom(roomName ? `room:${roomName}` : `public:${requested.id}`, roomName || 'global', requested);
  if (room.members.size + room.botCount >= room.map.maxPlayers) return ws.close(1013, 'Room full');
  room.members.add(ws);
  const deferred = url.searchParams.get('defer') === '1';
  const timeout = setTimeout(() => ws.close(1008, 'Map readiness timed out'), READY_TIMEOUT_MS);
  let player, id, offered = false;

  function join() {
    clearTimeout(timeout);
    const bots = parseInt(url.searchParams.get('bots'), 10);
    if (bots > 0 && !room.botCount) addBots(room, Math.min(bots, room.map.maxBots,
      Math.max(0, room.map.maxPlayers - room.members.size)), url.searchParams.get('diff'));
    const pu = url.searchParams.get('putype');
    if (PICKUP_TYPES.includes(pu) && !room.forceType) room.forceType = pu;
    if (!room.nextPickupAt) room.nextPickupAt = Date.now() + 10000;
    id = 'p' + nextId++;
    player = { id, ws, name: '', kills: 0, deaths: 0 };
    spawnPlayer(player, room);
    room.players.set(id, player);
    ws.send(JSON.stringify({ type: 'init', id, room: room.name, mapId: room.map.id, arena: room.map.model,
      x: player.x, z: player.z, feetY: player.feetY, ry: player.ry }));
  }

  room.ready.then(() => {
    if (ws.readyState !== 1) return;
    if ([...room.members].indexOf(ws) >= room.map.maxPlayers - room.botCount) return ws.close(1013, 'Room full');
    if (!deferred) { join(); return; }
    offered = true;
    ws.send(JSON.stringify({ type: 'map', mapId: room.map.id, room: room.name, warning: room.warning }));
  }).catch(err => { console.error('[maps] Room unavailable:', err.message); ws.close(1011, 'Map unavailable'); });

  ws.on('message', raw => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (!player) {
      if (deferred && msg.type === 'ready') {
        if (offered && msg.mapId === room.map.id) join(); else ws.close(1008, 'Wrong map');
      }
      return;
    }
    const world = room.world;

    if (msg.type === 'input') {
      if (!player.alive) return;
      const slot = msg.slot;
      if (slot === 1 || slot === 2 || slot === 5 || (slot === 3 && player.nades) || (slot === 4 && player.smokes)) {
        player.weaponSlot = slot;
      }
      if (msg.move !== undefined) {
        const move = player.move ??= { side: 0, forward: 0 };
        const valid = Number.isFinite(msg.move?.side) && Number.isFinite(msg.move?.forward);
        move.side = valid ? clamp(msg.move.side, -1, 1) : 0;
        move.forward = valid ? clamp(msg.move.forward, -1, 1) : 0;
        // Arena.stepPlayer bounds the vector length, without normalizing a partial stick to full speed.
      } else if (msg.keys && typeof msg.keys === 'object') {
        player.move = null;
        player.keys.w = !!msg.keys.w;
        player.keys.a = !!msg.keys.a;
        player.keys.s = !!msg.keys.s;
        player.keys.d = !!msg.keys.d;
      }
      if (Number.isFinite(msg.crouch)) player.requestedCrouch = clamp(msg.crouch, 0, 1);
      if (Number.isFinite(msg.ry)) player.ry = msg.ry;
      if (Number.isFinite(msg.pt)) player.pt = clamp(msg.pt, -1.5, 1.5);
      player.sprint = msg.sprint === true;
      player.reel = msg.reel === true;
      player.ads = msg.ads === true;
      return;
    }

    if (msg.type === 'jump') {
      if (Number.isSafeInteger(msg.seq)) player.jumpAck = msg.seq;
      if (player.alive && !room.matchEndsAt) Arena.jump(player, Date.now() < player.djUntil);
      return;
    }

    if (msg.type === 'grapple') {
      const now = Date.now();
      if (msg.action === 'payout' && Number.isFinite(msg.steps)) {
        Grapple.payout(player, msg.steps);
      } else if (msg.action === 'release' && player.hook) {
        if (now < player.hookUnlock) player.releaseQueued = true;
        else endHook(player, room, 'release', now);
      } else if (msg.action === 'fire' && player.alive && !room.matchEndsAt) {
        const dir = readVec3(msg.dir);
        if (!dir || !Math.hypot(...dir) || player.hook || now < Math.max(player.hookUnlock, player.hookReady)) {
          ws.send(JSON.stringify({ type: 'hook', id, event: 'unavailable', hook: player.hook }));
          return;
        }
        player.hookUnlock = now + 1000 * G.inputLock;
        const hit = Grapple.acquire(world, Grapple.eye(player), dir, now < player.takeReady ? [] : room.players.values(), id, msg.touch === true);
        if (!hit) { ws.send(JSON.stringify({ type: 'hook', id, event: 'miss' })); return; }
        player.hook = Grapple.launch(player, hit);
        player.spawnUntil = 0;
        hookEvent(player, room, 'fire', player.hook.point);
      }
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
      const kind = msg.kind;
      if (!player.alive || room.matchEndsAt || (kind !== 'grenade' && kind !== 'smoke')) return;
      const countKey = kind === 'smoke' ? 'smokes' : 'nades';
      if ((player[countKey] || 0) <= 0) return;
      const rawDir = readVec3(msg.dir);
      const dir = rawDir && normalize3(rawDir);
      if (!dir) return;
      const state = ProjectilePhysics.launch(player, dir, world);
      if (!state) return;
      player[countKey]--;
      const id = 'j' + room.nextPickupId++;
      room.projectiles.push({ id, kind, owner: player.id, born: Date.now(), ...state });
      room.broadcast({ type: 'proj', id, kind, by: player.id, remaining: player[countKey], ...state });
      return;
    }
  });

  ws.on('close', () => {
    clearTimeout(timeout);
    room.members.delete(ws);
    if (player) {
      room.players.delete(id);
      for (const p of room.players.values()) if (p.hook?.target === id) endHook(p, room, 'lost', Date.now());
      room.broadcast({ type: 'leave', id });
    }
    if (!room.members.size) rooms.delete(room.key);
  });
});

function explodeGrenade(p, room) {
  room.broadcast({ type: 'explosion', pid: p.id, x: round2(p.x), y: round2(p.y), z: round2(p.z) });
  if (room.matchEndsAt) return;
  for (const other of room.players.values()) {
    if (!other.alive) continue;
    if (Date.now() < other.spawnUntil) continue;
    const d = Math.hypot(other.x - p.x, other.y - 0.62 - p.y, other.z - p.z);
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

let lastTick;
function tick() {
  const now = Date.now();
  const dt = Math.min((now - lastTick) / 1000, 0.1);
  lastTick = now;

  for (const room of rooms.values()) {
    const world = room.world;
    if (!world || !room.players.size) continue;
    if (room.matchEndsAt && now >= room.matchEndsAt) resetMatch(room);

    for (const p of room.players.values()) {
      if (!room.matchEndsAt && !p.alive && now >= p.deadUntil) {
        spawnPlayer(p, room, now);
        room.broadcast({ type: 'respawn', id: p.id, x: p.x, z: p.z, feetY: p.feetY, ry: p.ry });
      }
      if (p.reload && now >= p.reload.readyAt) {
        p.mag[p.reload.slot] = WEAPONS[p.reload.slot].mag;
        p.reload = null;
      }
      simulate(p, room, dt, now);
    }

    // Read target poses after all actors have moved, regardless of room insertion order.
    let turned;
    if (!room.matchEndsAt) for (const threat of room.players.values()) {
      if (threat.hook?.phase !== 'enemy') continue;
      const enemy = room.players.get(threat.hook.target);
      if (!enemy?.alive || turned?.has(enemy.id)) continue;
      (turned ??= new Set()).add(enemy.id);
      const [yaw, pitch] = Grapple.turnTo(enemy, threat, dt);
      if (enemy.ws?.readyState === 1 && (yaw || pitch)) enemy.ws.send(JSON.stringify({type:'hookLook', yaw, pitch}));
    }
    for (const p of room.players.values()) if (p.hook?.phase === 'enemy') {
      const enemy = room.players.get(p.hook.target);
      const reason = Grapple.follow(p, world, enemy);
      if (reason) { endHook(p, room, reason, now); continue; }
      if (Grapple.reaction(p.hook, Grapple.looksAt(enemy, p, world), now/1000)) {
        if (enemy.isBot) { enemy.retaliateId = p.id; enemy.retaliateUntil = now + G.retaliationTime*1000; enemy.nextThink = 0; }
        endHook(p, room, 'broken', now);
        continue;
      }
      const pivot = Grapple.chest(p), a = p.hook.anchor;
      if (p.alive && !room.matchEndsAt && !p.releaseQueued && now >= p.takeReady && now >= enemy.spawnUntil &&
          Math.hypot(a[0]-pivot[0],a[1]-pivot[1],a[2]-pivot[2]) <= G.takedownRange) {
        p.takeReady = now + G.takedownCooldown*1000;
        endHook(p, room, 'takedown', now);
        killPlayer(enemy, p.id, room, 'grapple');
      }
    }
    for (const p of [...room.players.values()]) {
      if (p.isBot) updateBot(p, room, dt, now);
    }

    if (room.players.size > 0 && now >= room.nextPickupAt) {
      if (room.pickups.size < MAX_PICKUPS) {
        room.nextPickupAt = now + PICKUP_INTERVAL_MS;
        const type = room.forceType || PICKUP_TYPES[Math.floor(Math.random() * PICKUP_TYPES.length)];
        room.forceType = null;
        const u = {
          id: 'u' + room.nextPickupId++,
          type,
          ...Arena.spawnPoint(world)
        };
        room.pickups.set(u.id, u);
        room.broadcast({ type: 'pickupSpawn', id: u.id, kind: PU_LABELS[type], x: u.x, z: u.z, feetY: u.feetY });
      } else {
        room.nextPickupAt = now + 5000;
      }
    }

    if (room.pickups.size > 0) {
      for (const p of room.players.values()) {
        if (!p.alive) continue;
        for (const [uid, u] of room.pickups) {
          if (Math.hypot(p.x - u.x, p.feetY - u.feetY, p.z - u.z) < 1.4) {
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
      if (!ProjectilePhysics.advance(pr, now - pr.born, world)) continue;
      if (pr.kind === 'grenade') {
        explodeGrenade(pr, room);
      } else {
        const cloud = { id: pr.id, x: round2(pr.x), y: round2(pr.y), z: round2(pr.z), until: now + 9000 };
        room.smokes.push(cloud);
        room.broadcast({ type: 'smoke', pid: pr.id, ...cloud });
      }
      room.projectiles.splice(i, 1);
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
        y: round2(p.y),
        feetY: round2(p.feetY),
        speed: round2(p.speed),
        crouch: round2(p.crouch),
        vy: round2(p.vy),
        vx: round2(p.vx), vz: round2(p.vz), ...(p.coasting && { coasting: true }),
        grounded: p.grounded,
        jump2Used: p.jump2Used,
        jumpAck: p.jumpAck,
        ...(p.hook && { hook: p.hook }),
        slot: p.weaponSlot,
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
      .map(p => ({ id: p.id, n: (p.name || '').slice(0, 16), k: p.kills, d: p.deaths, bonus: p.bonus || 0 }))
      .sort((a, b) => b.k - a.k || b.bonus - a.bonus || a.d - b.d);

    room.broadcast({
      type: 'snapshot',
      players: list,
      board,
      powerups: [...room.pickups.values()].map(u => ({ id: u.id, type: u.type, x: u.x, z: u.z, feetY: u.feetY }))
    });
  }
}

loadArenaWorld().then(world => {
  console.info('[arena] collision bounds (metres)', world.bounds);
  server.listen(PORT, () => {
    lastTick = Date.now();
    setInterval(tick, Math.round(1000 / TICK_HZ));
    console.log(`FpShooter server listening on http://localhost:${server.address().port}`);
  });
}).catch(err => {
  console.error('[arena] cannot start server:', err);
  process.exitCode = 1;
});

module.exports = server;
