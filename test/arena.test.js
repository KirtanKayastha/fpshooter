'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const Arena = require('../public/js/arena');
const config = require('../public/js/game-config');
const MeshWorld = require('../public/js/mesh-world');
const { connect, startServer } = require('../test-support/live-server');

const quad = (a, b, c, d) => [[a, b, c], [a, c, d]];
const floor = quad([-20, 0, -20], [-20, 0, 20], [20, 0, 20], [20, 0, -20]);
const wallX = quad([0, 0, -4], [0, 3, -4], [0, 3, 4], [0, 0, 4]);
const wallZ = quad([-4, 0, 0], [-4, 3, 0], [4, 3, 0], [4, 0, 0]);
const authored = MeshWorld.fromGLB(readFileSync(require.resolve('../public/models/arena.glb')));

function near(actual, expected, tolerance = 1e-6) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
    `expected ${actual} to be within ${tolerance} of ${expected}`);
}

test('a second of walking or sprinting covers 4.5 or 7 metres at different frame rates', () => {
  const world = new MeshWorld(floor);
  for (const [sprint, metres] of [[false, 4.5], [true, 7]]) {
    const speed = config.movementSpeed(sprint, 0, false, false);
    for (const fps of [10, 30, 60, 144]) {
      for (const side of [0, 1]) {
        const p = Arena.playerAt(0, 0);
        for (let i = 0; i < fps; i++) Arena.stepPlayer(p, world, 1 / fps, side, 1, 0, speed);
        const forward = metres / Math.hypot(side, 1);
        near(p.x, side * forward);
        near(p.z, -forward);
        near(p.feetY, 0);
        assert.equal(p.grounded, true);
      }
    }
  }
});

test('large displacements stop one capsule radius from either side of a thin triangle wall', () => {
  for (const [axis, wall] of [['x', wallX], ['z', wallZ]]) {
    const world = new MeshWorld([...floor, ...wall]);
    for (const sign of [-1, 1]) {
      const p = Arena.playerAt(0, 0);
      p[axis] = sign * 8;
      Arena.moveHorizontal(p, axis === 'x' ? -sign * 20 : 0, axis === 'z' ? -sign * 20 : 0, world);
      near(p[axis], sign * Arena.RADIUS);
      near(p.feetY, 0);
    }
  }
});

test('diagonal sprinting preserves tangential movement along a wall and clears its end', () => {
  const world = new MeshWorld([...floor, ...wallX]);
  const p = Arena.playerAt(-1, 3);
  const sprint = config.movementSpeed(true, 0, false, false);
  for (let i = 0; i < 10; i++) Arena.stepPlayer(p, world, 0.1, 1, 1, 0, sprint);
  near(p.x, -Arena.RADIUS);
  near(p.z, 3 - 7 / Math.SQRT2);
  for (let i = 0; i < 10; i++) Arena.stepPlayer(p, world, 0.1, 1, 1, 0, sprint);
  assert.ok(p.x > 1 && p.z < -5, `failed to round the end of the wall at (${p.x}, ${p.z})`);
  near(p.feetY, 0);
});

test('low cover blocks walking, supports a jump landing and releases a player who walks off', () => {
  const front = quad([-3, 0, 0], [3, 0, 0], [3, 1, 0], [-3, 1, 0]);
  const top = quad([-3, 1, -3], [-3, 1, 0], [3, 1, 0], [3, 1, -3]);
  const world = new MeshWorld([...floor, ...front, ...top]);
  const p = Arena.playerAt(0, 2);
  for (let i = 0; i < 30; i++) Arena.stepPlayer(p, world, 1 / 30, 0, 1, 0);
  near(p.z, Arena.RADIUS);
  near(p.feetY, 0);
  assert.equal(p.crouch, 0, 'touching the side of low cover is not an overhead obstruction');

  assert.equal(Arena.jump(p, false), true);
  Arena.stepPlayer(p, world, 0.45, 0, 1, 0);
  Arena.stepPlayer(p, world, 0.5, 0, 0, 0);
  assert.ok(p.z < 0 && p.grounded, 'jump must land on the cover');
  near(p.feetY, 1);
  near(Arena.eyeHeight(p, 1), 1 + config.eyeHeight - config.crouchDrop);
  Arena.stepPlayer(p, world, 1.2, 0, 1, 0);
  assert.ok(p.z < -4 && p.grounded, 'walking off must land on the lower floor');
  near(p.feetY, 0);
});

test('a crouched player can stand up only after clearing a low ceiling', () => {
  const ceiling = quad([-2, 1.4, -2], [-2, 1.4, 2], [2, 1.4, 2], [2, 1.4, -2]);
  const world = new MeshWorld([...floor, ...ceiling]);
  const p = Arena.playerAt(0, 0);
  p.crouch = 1;
  Arena.stepPlayer(p, world, 1 / 30, 0, 0, 0);
  for (let i = 0; i < 30; i++) {
    p.crouch = 0; // Request standing on every input tick.
    Arena.stepPlayer(p, world, 1 / 30, 0, 1, 0);
    if (p.z >= -2) near(p.feetY + config.height - p.crouch * config.crouchDrop, 1.4);
  }
  assert.ok(p.z < -2 - Arena.RADIUS && p.grounded);
  near(p.crouch, 0);
});

test('a normal jump cannot cross high cover; only one extra jump is available before landing', () => {
  const world = new MeshWorld([...floor, ...wallZ]);
  const p = Arena.playerAt(0, Arena.RADIUS);
  assert.equal(Arena.jump(p, false), true);
  for (let i = 0; i < 45; i++) {
    Arena.stepPlayer(p, world, 1 / 60, 0, 1, 0);
    near(p.z, Arena.RADIUS);
  }
  assert.equal(p.grounded, true);
  assert.equal(Arena.jump(p, true), true);
  Arena.stepPlayer(p, world, 0.25, 0, 1, 0);
  assert.equal(Arena.jump(p, false), false);
  assert.equal(Arena.jump(p, true), true);
  assert.equal(Arena.jump(p, true), false);
  Arena.stepPlayer(p, world, 1.5, 0, 1, 0);
  assert.ok(p.z < -1 && p.grounded);
  assert.equal(p.jump2Used, false);
  near(p.feetY, 0);
});

test('the authored underpass and deck support jumps at the same x/z without switching floors', () => {
  for (const floorY of [0, 3.15]) {
    const feetY = Arena.supportHeight(-3.9, 21, floorY, authored);
    near(feetY, floorY, 0.001);
    assert.ok(Arena.canStand(-3.9, 21, feetY, authored));
    const p = Arena.playerAt(-3.9, 21, feetY);
    assert.equal(Arena.jump(p, false), true);
    let peak = feetY;
    for (let i = 0; i < 60; i++) {
      Arena.stepPlayer(p, authored, 1 / 60, 0, 0, 0);
      peak = Math.max(peak, p.feetY);
    }
    if (floorY === 0) near(peak + config.height, 2.85, 0.002);
    else assert.ok(peak > floorY + 1, 'jump above the deck must have open headroom');
    near(p.feetY, floorY, 0.001);
    assert.equal(p.grounded, true);
  }
});

test('walking up and down the authored ramp follows its slope without leaving the ground', () => {
  const p = Arena.playerAt(11.4, 9, Arena.supportHeight(11.4, 9, 0, authored));
  for (const forward of [1, -1]) {
    for (let i = 0; i < 40; i++) {
      Arena.stepPlayer(p, authored, 1 / 30, 0, forward, 0);
      assert.equal(p.grounded, true, `lost support at z=${p.z}`);
      // A round cap rests slightly higher than the triangle directly under its centre.
      const surfaceY = 0.03 + (9 - p.z) * (3 - 0.03) / 6;
      assert.ok(p.feetY >= surfaceY - 0.001 && p.feetY <= surfaceY + 0.06,
        `ramp surface at z=${p.z} is ${surfaceY}, feet are at ${p.feetY}`);
    }
    near(p.x, 11.4);
    near(p.z, forward === 1 ? 3 : 9);
  }
});

test('authored spawn candidates have capsule clearance and nearby support, including upper floors', () => {
  const points = Arena.spawnPoints(authored);
  assert.ok(points.some(p => Math.abs(p.feetY) < 0.01));
  assert.ok(points.some(p => Math.abs(p.feetY - 3.15) < 0.01));
  for (const { x, z, feetY } of points) {
    assert.ok(feetY < 6, 'do not spawn on the narrow perimeter or decorative tower tops');
    assert.ok(Arena.canStand(x, z, feetY, authored), `blocked spawn at (${x}, ${feetY}, ${z})`);
    near(Arena.supportHeight(x, z, feetY, authored), feetY, 0.01);
  }
});

test('network corrections do not blend through a wall or cancel an unacknowledged jump', () => {
  const world = new MeshWorld([...floor, ...wallX]);
  const p = Arena.playerAt(Arena.RADIUS, 0), snapshot = Arena.playerAt(-Arena.RADIUS, 0);
  Arena.reconcile(p, snapshot, world, true);
  near(p.x, snapshot.x);
  Arena.jump(p, false);
  Arena.stepPlayer(p, world, 0.05, 0, 0, 0);
  Arena.reconcile(p, snapshot, world, false);
  assert.ok(p.feetY > 0 && !p.grounded);
  Arena.reconcile(p, snapshot, world, true);
  near(p.feetY, snapshot.feetY);
  assert.equal(p.grounded, true);
  assert.equal(p.vy, 0);
});

test('a live shot and chasing bot stop at opposite faces of the same authored column', { timeout: 10000 }, async t => {
  const host = await startServer(t, [[1.8, -12.2, 0], [-10.7, -12.2, 0]], 0.25);
  const client = connect(t, host, { room: 'bot-cover', bots: 1 });
  const human = await client.next('init');
  client.send({ type: 'shoot', slot: 1, dir: [1, 0, 0] });
  const shot = await client.next('shot');
  assert.equal(shot.by, human.id);
  assert.deepEqual(shot.start, [-10.7, Arena.EYE, -12.2]);
  near(shot.end[0], -1.445, 0.006); // Network positions round to centimetres.
  assert.deepEqual(shot.end.slice(1), shot.start.slice(1));

  let contacts = 0;
  for (let i = 0; i < 18; i++) {
    const { players } = await client.next('snapshot');
    const bot = players.find(p => p.id !== human.id);
    assert.equal(players.find(p => p.id === human.id).sp, false, 'firing must end spawn protection');
    assert.equal(bot.feetY, 0);
    // Strafing can take the bot past the end of this finite face.
    if (bot.z < -12.9 || bot.z > -10.5) continue;
    assert.ok(bot.x >= 1.285 - 0.01, `bot penetrated the column at (${bot.x}, ${bot.z})`);
    if (Math.abs(bot.x - 1.285) < 0.01) contacts++;
  }
  assert.ok(contacts > 0, 'the bot must chase to the east face plus its capsule radius');
});
