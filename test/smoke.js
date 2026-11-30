'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const Arena = require('../public/js/arena');
const { connect, point, startServer } = require('../test-support/live-server');

async function checkInit(client, x, z) {
  const init = await client.next('init');
  assert.equal(init.mapId, 2);
  assert.deepEqual([init.x, init.z], [x, z]);
  assert.ok(Number.isFinite(init.ry));
  const snapshot = await client.next('snapshot');
  const self = snapshot.players.find(p => p.id === init.id);
  assert.equal(self.slot, 1);
  assert.deepEqual([self.x, self.z], [init.x, init.z]);
  assert.ok(Math.abs(self.ry - init.ry) <= 0.01, 'init yaw disagrees with snapshot');
  return init;
}

test('room map, solid cover, combat, scoreboard and respawn agree over WebSocket', { timeout: 20000 }, async t => {
  const host = await startServer(t, [
    ...point(0, -25), 0.5,  // A faces map 2's wall at z=-20.
    ...point(8, -24), 0.25, // B stays on the same side, in the clear firing lane.
    ...point(12, -24), 0.75 // B's respawn is distinct from the death position.
  ]);
  const page = await fetch(`http://${host}/`);
  assert.equal(page.status, 200);
  await page.arrayBuffer();

  const a = connect(t, host, { room: 'smoke', map: 2 });
  const ai = await checkInit(a, 0, -25);
  const b = connect(t, host, { room: 'smoke', map: 1 });
  const bi = await checkInit(b, 8, -24);
  b.send({ type: 'input', slot: 2 });

  const wall = Arena.MAP_LAYOUTS[2].find(([x, z]) => x === 0 && z === -20);
  const contactZ = wall[1] - wall[3] / 2 - Arena.RADIUS;
  a.send({ type: 'input', keys: { w: true }, ry: Math.PI });
  let held = 0;
  for (let i = 0; i < 60 && held < 8; i++) {
    const { players } = await a.next('snapshot');
    const self = players.find(p => p.id === ai.id);
    assert.equal(self.x, ai.x);
    assert.ok(self.z <= contactZ + 0.01, `walked into map 2's cover at z=${self.z}`);
    held = Math.abs(self.z - contactZ) <= 0.01 ? held + 1 : 0;
    if (held) assert.equal(players.find(p => p.id === bi.id).slot, 2, 'observer must see the equipped DMR');
  }
  assert.equal(held, 8, 'player should approach cover and stay stopped while pushing into it');
  a.send({ type: 'input', keys: {}, ry: 0 });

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
      b.send({ type: 'shoot', slot: 1, origin: [bi.x, 1.7, bi.z], dir: [0, 0, -1] });
    } else if (msg.type === 'snapshot') {
      const self = msg.players.find(p => p.id === ai.id);
      const victim = msg.players.find(p => p.id === bi.id);
      if (deathAt !== null) {
        assert.equal(victim.alive, false);
        assert.equal(victim.hp, 0);
        assert.ok(Math.hypot(victim.x - bi.x, victim.z - bi.z) < 0.05, 'dead player moved');
        const sa = msg.board.find(p => p.id === ai.id);
        const sb = msg.board.find(p => p.id === bi.id);
        assert.deepEqual([sa.k, sa.d, sb.k, sb.d], [1, 0, 0, 1]);
        frozen++;
      } else if (!victim.sp) {
        const dir = [victim.x - self.x, victim.y - 0.62 - self.y, victim.z - self.z];
        const distance = Math.hypot(...dir);
        a.send({ type: 'shoot', slot: 1, origin: [self.x, self.y, self.z], dir: dir.map(n => n / distance) });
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
  const { players } = await b.next('snapshot');
  const self = players.find(p => p.id === bi.id);
  assert.deepEqual([self.x, self.z], [respawn.x, respawn.z]);
  assert.ok(Math.hypot(self.x - bi.x, self.z - bi.z) > 0.5);
  assert.equal(self.alive, true);
  assert.equal(self.hp, 100);
});
