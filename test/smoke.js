'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const Arena = require('../public/js/arena');
const MeshWorld = require('../public/js/mesh-world');
const { connect, startServer } = require('../test-support/live-server');

async function checkInit(client, [x, z, feetY]) {
  const init = await client.next('init');
  assert.equal(init.arena, '/models/arena.glb');
  assert.deepEqual([init.x, init.z], [x, z]);
  assert.ok(Math.abs(init.feetY - feetY) <= 0.02, 'wrong spawn storey');
  assert.ok(Number.isFinite(init.ry));
  const snapshot = await client.next('snapshot');
  const self = snapshot.players.find(p => p.id === init.id);
  assert.equal(self.slot, 1);
  assert.deepEqual([self.x, self.z], [init.x, init.z]);
  assert.ok(Math.abs(self.feetY - init.feetY) <= 0.01);
  assert.equal(self.speed, 0);
  assert.ok(Math.abs(self.ry - init.ry) <= 0.01, 'init yaw disagrees with snapshot');
  return init;
}

test('walk and sprint cover distance at 4.5 and 7 m/s on the same ticks', { timeout: 10000 }, async t => {
  const laneA = [-6.15, 20.4, 3.15], laneB = [-6.15, 21.6, 3.15];
  const host = await startServer(t, [laneA, laneB]);
  const walker = connect(t, host), a = await checkInit(walker, laneA);
  const runner = connect(t, host), b = await checkInit(runner, laneB);
  const input = { type: 'input', keys: { w: true }, ry: -Math.PI / 2, ads: false, crouch: 0 };
  walker.send({ ...input, sprint: false });
  runner.send({ ...input, sprint: true });

  let start;
  for (let i = 0; i < 50; i++) {
    const { players } = await walker.next('snapshot');
    const walk = players.find(p => p.id === a.id), run = players.find(p => p.id === b.id);
    if (!run || !walk.speed || !run.speed) continue;
    assert.deepEqual([walk.speed, run.speed], [4.5, 7]);
    assert.deepEqual([walk.z, run.z], [a.z, b.z]);
    start ??= [walk.x, run.x];
    const walked = walk.x - start[0], sprinted = run.x - start[1];
    // Both displacements span the same ticks; allow for 0.01 m snapshot rounding.
    assert.ok(Math.abs(sprinted - walked * 7 / 4.5) < 0.03, `walked ${walked} m while sprinting covered ${sprinted} m`);
    if (walked >= 1.5) {
      t.diagnostic(`same-tick displacement: walk ${walked.toFixed(2)} m, sprint ${sprinted.toFixed(2)} m`);
      return;
    }
  }
  assert.fail('both players should advance along the deck');
});

test('both map URLs use the authored cover, movement, combat and respawn over WebSocket', { timeout: 20000 }, async t => {
  const approach = [-0.24, -17.76, 0]; // Plane to the front face of obj.049.
  const target = [2.85, -16.11, 0]; // Same side of the column, no cover between players.
  const deck = [-6.15, 21, 3.15]; // A different storey for the respawn.
  const host = await startServer(t, [approach, target, deck]);
  const page = await fetch(`http://${host}/`);
  assert.equal(page.status, 200);
  await page.arrayBuffer();

  const a = connect(t, host, { room: 'smoke', map: 2 });
  const ai = await checkInit(a, approach);
  const b = connect(t, host, { room: 'smoke', map: 1 });
  const bi = await checkInit(b, target);
  b.send({ type: 'input', slot: 2 });

  const { loadModelFile } = await import('../server/model-loader.mjs');
  const world = MeshWorld.fromScene((await loadModelFile(new URL(ai.arena, `http://${host}`))).scene);
  const faceZ = ai.z + world.raycast([ai.x, ai.feetY + 1, ai.z], [0, 0, 1], 10);
  assert.ok(Math.abs(faceZ + 12.9) < 0.01, 'the advertised mesh must have the authored column face');
  const contactZ = faceZ - Arena.RADIUS;
  a.send({ type: 'input', keys: { w: true }, ry: Math.PI, sprint: true, ads: false, crouch: 0 });
  let held = 0;
  for (let i = 0; i < 80 && held < 8; i++) {
    const { players } = await a.next('snapshot');
    const self = players.find(p => p.id === ai.id);
    assert.equal(self.x, ai.x);
    assert.ok(self.z <= contactZ + 0.015, `walked into obj.049 at z=${self.z}`);
    held = Math.abs(self.z - contactZ) <= 0.015 && self.speed === 0 ? held + 1 : 0;
    if (held) assert.equal(players.find(p => p.id === bi.id).slot, 2, 'observer must see the equipped DMR');
  }
  assert.equal(held, 8, 'player should approach cover and stay stopped while pushing into it');
  a.send({ type: 'input', keys: {}, sprint: false, ry: 0 });

  let shots = 0;
  let deathAt = null;
  let frozen = 0;
  for (;;) {
    const msg = await a.next();
    if (msg.type === 'shot') {
      assert.equal(msg.by, ai.id, 'dead B must not be able to shoot');
      shots++;
    } else if (msg.type === 'death') {
      assert.equal(msg.victim, bi.id);
      assert.equal(msg.killer, ai.id);
      assert.ok(shots >= 4, `only ${shots} shots before death`);
      deathAt = performance.now();
      b.send({ type: 'input', keys: { w: true }, ry: 0 });
      b.send({ type: 'shoot', slot: 1, dir: [0, 0, -1] });
    } else if (msg.type === 'snapshot') {
      const self = msg.players.find(p => p.id === ai.id);
      const victim = msg.players.find(p => p.id === bi.id);
      if (deathAt !== null) {
        assert.equal(victim.alive, false);
        assert.equal(victim.hp, 0);
        assert.equal(victim.speed, 0);
        assert.ok(Math.hypot(victim.x - bi.x, victim.feetY - bi.feetY, victim.z - bi.z) < 0.05, 'dead player moved');
        const sa = msg.board.find(p => p.id === ai.id);
        const sb = msg.board.find(p => p.id === bi.id);
        assert.deepEqual([sa.k, sa.d, sb.k, sb.d], [1, 0, 0, 1]);
        frozen++;
      } else if (!victim.sp) {
        const dir = [victim.x - self.x, victim.y - 0.62 - self.y, victim.z - self.z];
        const distance = Math.hypot(...dir);
        const aim = dir.map(n => n / distance);
        assert.ok(world.raycast([self.x, self.y, self.z], aim, distance) >= distance - 0.01, 'firing lane is blocked');
        a.send({ type: 'shoot', slot: 1, dir: aim });
      }
    } else if (msg.type === 'respawn') {
      assert.equal(msg.id, bi.id);
      assert.ok(deathAt !== null && frozen > 0, 'missing frozen snapshots before respawn');
      const delay = performance.now() - deathAt;
      assert.ok(delay >= 2800 && delay < 6000, `respawn delay was ${delay} ms`);
      assert.ok(Math.hypot(msg.x - bi.x, msg.z - bi.z) > 0.5, 'respawn did not relocate B');
      break;
    }
  }

  const respawn = await b.next('respawn');
  assert.equal(respawn.id, bi.id);
  assert.deepEqual([respawn.x, respawn.z], deck.slice(0, 2));
  assert.ok(Math.abs(respawn.feetY - deck[2]) < 0.02, 'respawn must identify the upper deck');
  const { players } = await b.next('snapshot');
  const self = players.find(p => p.id === bi.id);
  assert.deepEqual([self.x, self.z], [respawn.x, respawn.z]);
  assert.ok(Math.abs(self.feetY - respawn.feetY) <= 0.01, 'respawn height disagrees with snapshot');
  assert.ok(Math.hypot(self.x - bi.x, self.z - bi.z) > 0.5);
  assert.equal(self.alive, true);
  assert.equal(self.hp, 100);
});
