'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const Arena = require('../public/js/arena');
const { connect, point, startServer } = require('../test-support/live-server');

test('large moves stop at the near side of cover from all four directions', () => {
  const props = [[0, 0, 0.2, 0.2, 4]];
  for (const axis of ['x', 'z']) {
    for (const sign of [-1, 1]) {
      const p = Arena.playerAt(0, 0);
      p[axis] = sign * 8;
      Arena.moveHorizontal(p, axis === 'x' ? -sign * 20 : 0, axis === 'z' ? -sign * 20 : 0, props);
      assert.equal(p[axis], sign * (0.1 + Arena.RADIUS));
      assert.equal(p.feetY, 0);
    }
  }
});

test('sprinting diagonally slides along a wall at low frame rates, then past its end', () => {
  const props = [[0, 0, 20, 0.2, 3]];
  const p = Arena.playerAt(-8, 3);
  for (let i = 0; i < 8; i++) {
    Arena.stepPlayer(p, props, 0.1, 1, 1, 0, 1.45 * Arena.BOOST);
    assert.ok(p.z >= 0.1 + Arena.RADIUS);
    assert.equal(p.feetY, 0);
  }
  assert.ok(p.x > 5, 'contact should not cancel sideways movement');
  for (let i = 0; i < 40; i++) Arena.stepPlayer(p, props, 0.1, 1, 1, 0, 1.45 * Arena.BOOST);
  assert.deepEqual([p.x, p.z], [Arena.MOVE_LIMIT, -Arena.MOVE_LIMIT]);
});

test('low cover requires a jump, supports crouching, and releases a player who walks off', () => {
  const props = [Arena.MAP_LAYOUTS[1][0]];
  const p = Arena.playerAt(0, 4);
  for (let i = 0; i < 30; i++) Arena.stepPlayer(p, props, 1 / 30, 0, 1, 0, 1);
  assert.equal(p.z, 3 + Arena.RADIUS);
  assert.equal(p.feetY, 0);

  assert.ok(Arena.jump(p, false));
  for (let i = 0; i < 10; i++) Arena.stepPlayer(p, props, 1 / 30, 0, 1, 0, 1);
  for (let i = 0; i < 20; i++) Arena.stepPlayer(p, props, 1 / 30, 0, 0, 0, 1);
  assert.ok(p.z < 3 && p.grounded);
  assert.equal(p.feetY, 1.1);
  assert.equal(Arena.eyeHeight(p, 1), 1.1 + Arena.EYE - 0.62);
  assert.equal(Arena.eyeHeight(p, 0), 1.1 + Arena.EYE);

  for (let i = 0; i < 40; i++) Arena.stepPlayer(p, props, 1 / 30, 0, 1, 0, 1);
  assert.ok(p.z < -4 && p.grounded);
  assert.equal(p.feetY, 0);
});

test('a normal jump cannot clear high walls; the power-up grants only one extra jump per landing', () => {
  const props = [[0, 0, 4, 0.2, 2.4]];
  const p = Arena.playerAt(0, 0.1 + Arena.RADIUS);
  Arena.jump(p, false);
  for (let i = 0; i < 40; i++) {
    assert.equal(Arena.jump(p, false), false);
    Arena.stepPlayer(p, props, 1 / 100, 0, 1, 0, 1);
    assert.equal(p.z, 0.1 + Arena.RADIUS);
  }
  assert.equal(Arena.jump(p, true), true);
  assert.equal(Arena.jump(p, true), false);
  for (let i = 0; i < 90; i++) Arena.stepPlayer(p, props, 1 / 60, 0, 1, 0, 1);
  assert.ok(p.z < -1 && p.grounded);
  assert.equal(p.jump2Used, false);
});

test('spawns have room for the full player even when every random draw hits a prop', t => {
  t.mock.method(Math, 'random', () => 0.5);
  for (const props of Object.values(Arena.MAP_LAYOUTS)) {
    const { x, z } = Arena.spawnPoint(props);
    assert.ok(Math.max(Math.abs(x), Math.abs(z)) < Arena.MOVE_LIMIT);
    assert.equal(Arena.groundHeight(x, z, props), 0);
  }
});

test('a network correction does not blend through a wall or cancel an unacknowledged jump', () => {
  const props = [[0, 0, 0.2, 4, 3]];
  const p = Arena.playerAt(0.1 + Arena.RADIUS, 0);
  const snapshot = Arena.playerAt(-p.x, 0);
  Arena.reconcile(p, snapshot, props, true);
  assert.equal(p.x, snapshot.x);
  Arena.jump(p, false);
  Arena.stepPlayer(p, props, 0.05, 0, 0, 0, 1);
  Arena.reconcile(p, snapshot, props, false);
  assert.ok(p.feetY > 0 && !p.grounded);
  Arena.reconcile(p, snapshot, props, true);
  assert.deepEqual(p, snapshot);
});

test('live bots and shots stop on their respective sides of the same wall', { timeout: 8000 }, async t => {
  const host = await startServer(t, [0, ...point(0, 18), 0, ...point(0, 4), 0]);
  const client = connect(t, host, { room: 'bot-cover', map: 1, bots: 1 });
  const player = await client.next('init');
  client.send({ type: 'shoot', slot: 1, dir: [0, 0, 1] });
  const shot = await client.next('shot');
  assert.equal(shot.by, player.id);
  assert.deepEqual(shot.start, [0, Arena.EYE, 4]);
  assert.deepEqual(shot.end, [0, Arena.EYE, 13.4]);

  const farFace = 14 + 0.6 + Arena.RADIUS;
  let contacts = 0;
  for (let i = 0; i < 60 && contacts < 2; i++) {
    const { players } = await client.next('snapshot');
    const bot = players.find(p => p.id !== player.id);
    assert.equal(bot.feetY, 0);
    assert.equal(Arena.groundHeight(bot.x, bot.z, Arena.MAP_LAYOUTS[1]), 0, 'bot moved inside cover');
    if (Math.abs(bot.x) < 4 && Math.abs(bot.z - farFace) < 0.01) contacts++;
  }
  assert.equal(contacts, 2, 'bot should approach the player and stop at the far face');
});
