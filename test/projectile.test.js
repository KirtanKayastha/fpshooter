'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const { RADIUS, launch, advance } = require('../public/js/projectile');

const wall = [[0, 0, 0.02, 4, 2]];
const half = 30;
const item = fields => ({ kind: 'grenade', x: 0, y: 1, z: 0, vx: 0, vy: 0, vz: 0, ...fields });

test('launch starts at the player, not across the adjacent wall', () => {
  const player = { x: -0.3, y: 1.2, z: 0.5 };
  const p = launch(player, [1, 0, 0], wall, half);
  assert.deepEqual([p.x, p.y, p.z], [player.x, player.y, player.z]);
  advance(p, 50, wall, half);
  assert.ok(p.vx < 0 && p.x < -RADIUS - 0.01);
  assert.equal(launch({ ...player, x: -0.05 }, [1, 0, 0], wall, half), null);
  assert.equal(launch({ ...player, x: half }, [1, 0, 0], wall, half), null);
});

test('thin box faces stop a fast sweep in either direction on either axis', () => {
  for (const axis of ['x', 'z']) {
    const props = axis === 'x' ? wall : [[0, 0, 4, 0.02, 2]];
    for (const sign of [-1, 1]) {
      const p = item({ [axis]: -sign, ['v' + axis]: sign * 360 });
      advance(p, 10, props, half);
      assert.ok(p[axis] * sign < -RADIUS - 0.01);
      assert.equal(p['v' + axis], -sign * 216);
    }
  }
});

test('nearest impact wins regardless of prop order; clear paths are not blocked', () => {
  const far = [1, 0, 0.02, 4, 2];
  for (const props of [[far, ...wall], [...wall, far]]) {
    const p = item({ x: -1, vx: 480 });
    advance(p, 10, props, half);
    assert.ok(p.x < -RADIUS - 0.01 && p.vx < 0);
  }
  for (const p of [item({ x: -1, vx: 360, y: 3 }), item({ x: -1, vx: 360, z: 2.2 })]) {
    advance(p, 10, wall, half);
    assert.ok(p.x > 1 && p.vx > 0);
  }
});

test('a box corner and each outer arena corner reflect both entering components', () => {
  const p = item({ x: -1, z: -1, vx: 240, vz: 240 });
  advance(p, 10, [[0, 0, 0.2, 0.2, 2]], half);
  assert.ok(p.vx < 0 && p.vz < 0 && p.x < -0.1 - RADIUS && p.z < -0.1 - RADIUS);
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const q = item({ x: sx * 2, z: sz * 2, vx: sx * 240, vz: sz * 240 });
      advance(q, 10, [], 3);
      assert.ok(q.vx * sx < 0 && q.vz * sz < 0);
      assert.ok(Math.abs(q.x) < 3 - RADIUS && Math.abs(q.z) < 3 - RADIUS);
    }
  }
});

test('falling items bounce on the floor or box top; a gentle smoke landing uses its actual height', () => {
  for (const h of [0, 2]) {
    const props = h ? [[0, 0, 4, 4, h]] : [];
    const p = item({ y: h + 0.4, vy: -60 });
    advance(p, 10, props, half);
    assert.ok(p.y >= h + RADIUS && p.vy > 0);
    const smoke = item({ kind: 'smoke', y: h + RADIUS + 0.02, vy: -2 });
    assert.equal(advance(smoke, 50, props, half), true);
    assert.ok(Math.abs(smoke.y - (h + RADIUS)) < 1e-9);
    const landed = { ...smoke };
    advance(smoke, 900, props, half);
    assert.deepEqual(smoke, landed);
  }
  const airborne = item({ kind: 'smoke', y: 100 });
  assert.equal(advance(airborne, 2499, [], half), false);
  assert.equal(advance(airborne, 2500, [], half), true);
});

test('browser frames and server ticks agree through bounces and expiration', () => {
  const browser = {};
  runInNewContext(readFileSync(require.resolve('../public/js/projectile'), 'utf8'), browser);
  const serverState = item({ x: -1, y: 1.5, vx: 15, vy: 4, vz: 2 });
  const rendered = { ...serverState };
  let tick = 0, frame = 0;
  for (const age of [100, 390, 970, 1600, 3000]) {
    for (; tick < age; tick += 33) advance(serverState, tick, wall, 6);
    for (; frame < age; frame += 13) browser.ProjectilePhysics.advance(rendered, frame, wall, 6);
    assert.equal(advance(serverState, age, wall, 6), age >= 1600);
    browser.ProjectilePhysics.advance(rendered, age, wall, 6);
    assert.deepEqual(rendered, serverState);
  }
});
