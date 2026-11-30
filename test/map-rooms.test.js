'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const WebSocket = require('ws');
const maps = require('../public/js/maps');
const { startServer, connect } = require('../test-support/live-server');

test('named rooms agree before download; public rooms remain isolated and only ready clients spawn', { timeout: 15000 }, async t => {
  const host = await startServer(t);
  const a = connect(t, host, { room: 'derby', map: 'stadium', defer: 1 });
  assert.equal((await a.next('map')).mapId, 'stadium');
  const b = connect(t, host, { room: 'derby', map: 'arena', defer: 1 });
  assert.equal((await b.next('map')).mapId, 'stadium');
  const pub = connect(t, host, { map: 'arena' });
  assert.equal((await pub.next('init')).arena, maps.get('arena').model);
  b.send({ type: 'input', keys: { w: true } });
  a.send({ type: 'ready', mapId: 'stadium' });
  const init = await a.next('init');
  assert.equal(init.mapId, 'stadium'); assert.equal(init.arena, maps.get('stadium').model);
  assert.ok(maps.get('stadium').spawns.some(([x, y, z]) => init.x === x && init.z === z && Math.abs(init.feetY - y) < .32));
  assert.deepEqual((await a.next('snapshot')).players.map(p => p.id), [init.id]);
  b.send({ type: 'ready', mapId: 'stadium' });
  const bi = await b.next('init');
  assert.deepEqual((await b.next('snapshot')).players.map(p => p.id).sort(), [init.id, bi.id].sort());
  assert.equal((await pub.next('snapshot')).players.length, 1);
  const other = connect(t, host, { map: 'stadium' });
  assert.equal((await other.next('init')).mapId, 'stadium');
  assert.equal((await other.next('snapshot')).players.length, 1, 'public stadium is not the named stadium');
});

test('a failed collider falls back for the whole named room; a wrong ready cannot spawn', { timeout: 10000 }, async t => {
  const host = await startServer(t, [], undefined, 'stadium');
  const a = connect(t, host, { map: 'stadium', room: 'fallback', defer: 1 });
  const offer = await a.next('map');
  assert.equal(offer.mapId, 'arena'); assert.match(offer.warning, /stadium/i);
  const b = connect(t, host, { map: 'stadium', room: 'fallback' });
  assert.equal((await b.next('init')).mapId, 'arena');
  const closed = once(a.ws, 'close');
  a.send({ type: 'ready', mapId: 'stadium' });
  assert.equal((await closed)[0], 1008);
  assert.equal((await b.next('snapshot')).players.length, 1);
});

test('pending reservations respect player limits and are released on disconnect', { timeout: 15000 }, async t => {
  const host = await startServer(t), arena = maps.list[0], query = {room: 'capacity', map:arena.id, defer:1};
  const holders = [];
  for (let i = 0; i < arena.maxPlayers; i++) {
    const c = connect(t, host, query); await c.next('map'); holders.push(c);
  }
  const extra = new WebSocket(`ws://${host}/?${new URLSearchParams(query)}`);
  t.after(() => extra.terminate()); assert.equal((await once(extra, 'close'))[0], 1013);
  const closed = once(holders[0].ws, 'close'); holders[0].ws.close(); await closed;
  const next = connect(t, host, query); assert.equal((await next.next('map')).mapId, arena.id);
});

test('live stadium shots and grapples attach to the same physical goal crossbar', { timeout: 9000 }, async t => {
  const host = await startServer(t, [[0, 46, 0]]);
  const c = connect(t, host, { map: 'stadium', room: 'crossbar' });
  assert.equal((await c.next('init')).mapId, 'stadium');
  const dir = [0, 2.73 - 1.65, 52.87 - 46];
  c.send({ type: 'shoot', slot: 1, dir });
  const shot = await c.next('shot');
  assert.ok(Math.abs(shot.end[2] - 52.87) < .18 && Math.abs(shot.end[1] - 2.73) < .12, JSON.stringify(shot));
  c.send({ type: 'grapple', action: 'fire', dir });
  assert.equal((await c.next('hook')).event, 'fire');
  const attach = await c.next('hook');
  assert.equal(attach.event, 'attach'); assert.equal(attach.hook.phase, 'wall');
  assert.ok(Math.hypot(...attach.point.map((v, i) => v - shot.end[i])) < .05);
});

test('stadium practice spawns a moving bot on the pitch and keeps its scoreboard separate', { timeout: 10000 }, async t => {
  const host = await startServer(t, [[-24,-38,0],[24,38,0]]);
  const c = connect(t, host, { map: 'stadium', room: 'drill', bots: 1 });
  const init = await c.next('init'); assert.equal(init.mapId, 'stadium');
  let snap, bot;
  do { snap = await c.next('snapshot'); bot = snap.players.find(p => p.id !== init.id); }
  while (!bot || Math.hypot(bot.x + 24, bot.z + 38) < 1);
  assert.equal(snap.board.length, 2); assert.ok(Math.abs(bot.feetY) < .03 && bot.speed > 0);
});

test('stadium bots use waypoints to run around, not through, both dugouts', async () => {
  const Arena = require('../public/js/arena'), nextWaypoint = require('../server/bot-navigation');
  const map = maps.get('stadium'), world = await require('../server/arena-world')(map);
  for (const z of [-12.5,12.5]) {
    const bot = Arena.playerAt(36,z,0), target = { ...Arena.playerAt(41.98,z,0), id: 'target' };
    let detour = 0;
    for (let tick=0;tick<300 && Math.hypot(bot.x-target.x,bot.z-z)>.4;tick++) {
      const n = nextWaypoint(bot,target,map,world,tick*1000/30) || [target.x,0,z];
      Arena.stepPlayer(bot, world, 1/30, 0, 1, Math.atan2(bot.x-n[0], bot.z-n[2]));
      detour = Math.max(detour,Math.abs(bot.z-z));
    }
    assert.ok(detour>4 && Math.hypot(bot.x-target.x,bot.z-z)<.4, 'must reach the other side of the shelter');
  }
});
