'use strict';

const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const test = require('node:test');
const { runInNewContext } = require('node:vm');
const MeshWorld = require('../public/js/mesh-world');
const loadArenaWorld = require('../server/arena-world');
const { RADIUS, launch, advance } = require('../public/js/projectile');

const quad = (a, b, c, d) => [[a, b, c], [a, c, d]];
const floor = quad([-20, 0, -20], [-20, 0, 20], [20, 0, 20], [20, 0, -20]);
const wallX = x => quad([x, 0, -2], [x, 2, -2], [x, 2, 2], [x, 0, 2]);
const wallZ = quad([-2, 0, 0], [-2, 2, 0], [2, 2, 0], [2, 0, 0]);
let authored;
test.before(async () => { authored = await loadArenaWorld(); });
const item = fields => ({ kind: 'grenade', x: 0, y: 1, z: 0, vx: 0, vy: 0, vz: 0, ...fields });

function near(actual, expected, tolerance = 1e-6) {
  assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) <= tolerance,
    `expected ${actual} to be within ${tolerance} of ${expected}`);
}

test('launch starts at the player and rejects spheres overlapping the authored column or deck', () => {
  const player = { x: -1.75, y: 1.65, z: -12.2 }, dir = [1, 0, 0];
  const p = { kind: 'grenade', ...launch(player, dir, authored) };
  assert.deepEqual([p.x, p.y, p.z], [player.x, player.y, player.z]);
  assert.equal(RADIUS, 0.15);
  assert.equal(launch({ ...player, x: -1.445 - 0.14 }, dir, authored), null);
  assert.equal(launch({ x: -3.9, y: 3, z: 21 }, dir, authored), null);
  advance(p, 50, authored);
  near(p.vx, -9);
  assert.ok(p.x < -1.445 - RADIUS, 'the throw must rebound on the launch side of the column');
});

test('fast sweeps bounce off both sides of thin triangle walls without tunnelling', () => {
  for (const [axis, wall] of [['x', wallX(0)], ['z', wallZ]]) {
    const world = new MeshWorld([...floor, ...wall]);
    for (const sign of [-1, 1]) {
      const p = item({ [axis]: -sign, ['v' + axis]: sign * 360 });
      advance(p, 10, world);
      assert.ok(sign * p[axis] < -RADIUS, `crossed or stuck to the ${axis} face`);
      near(p['v' + axis], -sign * 360 * 0.6);
    }
  }
});

test('the near face wins in either triangle order; a triangle does not fill its bounding rectangle', () => {
  const nearWall = wallX(0), farWall = wallX(2.6);
  for (const walls of [[...nearWall, ...farWall], [...farWall, ...nearWall]]) {
    const world = new MeshWorld([...floor, ...walls]), p = item({ x: -1, vx: 480 });
    advance(p, 10, world);
    assert.ok(p.x < -1 && p.vx < 0, `missed the nearer triangle face, ended at x=${p.x}`);
  }
  const triangle = [[0, 0, -2], [0, 0, 2], [0, 2, -2]];
  const world = new MeshWorld([...floor, triangle]);
  for (const [z, blocked] of [[-1.5, true], [1.5, false]]) {
    const p = item({ x: -1, z, y: 1.25, vx: 360 });
    advance(p, 10, world);
    if (blocked) assert.ok(p.x < -RADIUS && p.vx < 0);
    else assert.ok(p.x > 1 && p.vx > 0, 'a triangle must not fill its bounding rectangle');
  }
});

test('two actual perpendicular faces reflect both entering components at a corner', () => {
  const world = new MeshWorld([...floor, ...wallX(0), ...wallZ]);
  const p = item({ x: -1, z: -1, vx: 240, vz: 240 });
  advance(p, 10, world);
  near(p.vx, -144);
  near(p.vz, -144);
  assert.ok(p.x < -RADIUS && p.z < -RADIUS);
});

test('grenades rebound and smoke settles a radius above either authored floor at the same x/z', () => {
  for (const floorY of [0, 3.15]) {
    const p = item({ x: -3.9, y: floorY + 0.4, z: 21, vy: -60 });
    const falling = { ...p, y: floorY + 1 };
    advance(falling, 10, authored);
    advance(p, 10, authored);
    assert.ok(falling.vy < 0 && p.y >= floorY + RADIUS - 0.001);
    near(p.vy, -falling.vy * 0.35);

    const smoke = item({ kind: 'smoke', x: -3.9, y: floorY + RADIUS + 0.02, z: 21, vy: -2 });
    assert.equal(advance(smoke, 50, authored), true);
    near(smoke.y, floorY + RADIUS, 0.001);
    const settled = { ...smoke };
    assert.equal(advance(smoke, 900, authored), true);
    assert.deepEqual(smoke, settled);
  }
});

test('the underside of the authored deck reflects an upward throw without settling smoke', () => {
  const p = item({ kind: 'smoke', x: -3.9, y: 2.5, z: 21, vy: 60 });
  assert.equal(advance(p, 10, authored), false);
  assert.ok(p.vy < 0 && p.y <= 2.85 - RADIUS + 0.001, `crossed the ceiling at y=${p.y}`);
  const y = p.y;
  assert.equal(advance(p, 33, authored), false);
  assert.ok(p.y < y, 'the throw must continue downward after the ceiling impact');
});

test('airborne smoke expires at its deadline without inventing a landing', () => {
  const world = new MeshWorld(floor), p = item({ kind: 'smoke', y: 100 });
  assert.equal(advance(p, 2499, world), false);
  assert.equal(advance(p, 2500, world), true);
  assert.ok(p.y > RADIUS);
});

test('repeated browser frames and server ticks agree through bounces and expiration', () => {
  const browser = {};
  for (const script of ['../public/js/mesh-world', '../public/js/projectile']) {
    runInNewContext(readFileSync(require.resolve(script), 'utf8'), browser);
  }
  const triangles = [...floor, ...wallX(0)];
  const world = new MeshWorld(triangles), renderWorld = new browser.MeshWorld(triangles);
  const player = { x: -1, y: 1.4, z: 0.5 }, dir = [1, 0, 0];
  const server = { kind: 'grenade', ...launch(player, dir, world) };
  const rendered = { kind: 'grenade', ...browser.ProjectilePhysics.launch(player, dir, renderWorld) };
  let tick = 0, frame = 0, expired;
  for (const age of [100, 390, 970, 1599, 1600, 3000]) {
    for (; tick < age; tick += 33) advance(server, tick, world);
    for (; frame < age; frame += 13) browser.ProjectilePhysics.advance(rendered, frame, renderWorld);
    assert.equal(advance(server, age, world), age >= 1600);
    assert.equal(browser.ProjectilePhysics.advance(rendered, age, renderWorld), age >= 1600);
    assert.deepEqual(rendered, server, `render and server disagree at ${age} ms`);
    browser.ProjectilePhysics.advance(rendered, age, renderWorld);
    assert.deepEqual(rendered, server, 'repeated render age must not advance the simulation');
    if (age === 100) assert.ok(server.vx < 0, 'trajectory must include a wall bounce');
    if (age === 1600) expired = { ...server };
  }
  assert.deepEqual(server, expired, 'expired grenade must no longer move');
});
