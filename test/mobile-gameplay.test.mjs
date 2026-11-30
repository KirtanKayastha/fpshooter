import assert from 'node:assert/strict';
import test from 'node:test';
import { Euler, Group, PerspectiveCamera, Quaternion } from 'three';
import { createViewInput } from '../public/js/view-input.mjs';
import { profiles, readTouchSettings, saveTouchSettings } from '../public/js/mobile-profile.mjs';
import config from '../public/js/game-config.js';
import live from '../test-support/live-server.js';

test('live joystick packets retain partial speed, stop, and hand back to desktop WASD', { timeout: 8000 }, async t => {
  const host = await live.startServer(t, [[-6.15, 20.4, 3.15]]);
  const player = live.connect(t, host, { room: 'stick' });
  const { id } = await player.next('init');
  async function input(payload, speed) {
    player.send({ type: 'input', ry: 0, ...payload });
    for (let i = 0; i < 35; i++) {
      const pose = (await player.next('snapshot')).players.find(p => p.id === id);
      if (Math.abs(pose.speed - speed) < 0.015) return pose;
    }
    assert.fail(`Expected server speed ${speed} m/s`);
  }
  await input({ move: { side: 0.3, forward: 0.4 } }, config.walkSpeed * 0.5);
  await input({ move: { side: 1, forward: 1 }, sprint: true }, config.sprintSpeed);
  const stop = await input({ move: { side: 0, forward: 0 } }, 0);
  const next = (await player.next('snapshot')).players.find(p => p.id === id);
  assert.deepEqual([next.x, next.z], [stop.x, stop.z]);
  await input({ keys: { s: true } }, config.walkSpeed);
  await input({ keys: {} }, 0);
});

test('mouse camera gain is unchanged; touch gain and pitch limits do not depend on frame rate', () => {
  const camera = new PerspectiveCamera(), view = createViewInput(camera);
  view.look(60, -50);
  const expected = new Quaternion().setFromEuler(new Euler(.1, -.12, 0, 'YXZ'));
  assert.ok(camera.quaternion.angleTo(expected) < 1e-6);
  camera.quaternion.identity();
  for (let i = 0; i < 6; i++) view.look(5, -50 / 12, 2, 1.5);
  assert.ok(camera.quaternion.angleTo(expected) < 1e-6);
  view.look(0, 3000, 2, 1.5);
  assert.ok(Math.abs(new Euler().setFromQuaternion(camera.quaternion, 'YXZ').x + 1.5) < 1e-6);
});

test('touch aim slowdown requires a living opponent under the crosshair, without walls or smoke', () => {
  const camera = new PerspectiveCamera(), view = createViewInput(camera);
  camera.position.y = config.eyeHeight;
  const actor = { group: new Group(), buffer: [{ crouch: 0 }], dead: false };
  actor.group.position.z = -9;
  const opponents = new Map([['p2', actor]]);
  const space = { raycast: (_o, _d, range) => range }, wall = { raycast: () => 4 };
  const start = camera.quaternion.clone();
  assert.ok(view.overOpponent(opponents, space, [], config));
  assert.equal(view.overOpponent(opponents, wall, [], config), false);
  const smoke = { group: new Group() }; smoke.group.position.z = -5;
  assert.equal(view.overOpponent(opponents, space, [smoke], config), false);
  actor.dead = true;
  assert.equal(view.overOpponent(opponents, space, [], config), false);
  actor.dead = false; actor.group.position.x = 1.5;
  assert.equal(view.overOpponent(opponents, space, [], config), false);
  assert.deepEqual(camera.quaternion.toArray(), start.toArray(), 'assistance never turns the camera');
});

test('touch settings survive reload, validate stale values and stay in mobile graphics budgets', t => {
  let stored = '';
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: () => stored, setItem: (_key, value) => { stored = value; }
  } });
  t.after(() => { if (original) Object.defineProperty(globalThis, 'localStorage', original); else delete globalThis.localStorage; });
  assert.deepEqual(readTouchSettings(), { quality: 'low', sensitivity: 1, assist: true });
  const custom = { quality: 'medium', sensitivity: 1.7, assist: false };
  saveTouchSettings(custom);
  assert.deepEqual(readTouchSettings(), custom);
  stored = '{"quality":"other","sensitivity":100}';
  assert.deepEqual(readTouchSettings(), { quality: 'low', sensitivity: 2.5, assist: true });
  assert.ok(profiles.low.pixels < profiles.medium.pixels && profiles.medium.pixels < profiles.high.pixels);
  assert.ok(Object.values(profiles).every(profile => profile.dpr <= 1.5));
});
