'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { connect, point, startServer } = require('../test-support/live-server');

for (const [kind, typeDraw] of [['grenade', 0.2], ['smoke', 0.35]]) {
  test(`${kind} pickup updates inventory and produces its projectile and effect`, { timeout: 25000 }, async t => {
    // The pickup is six metres east of the player, along an unobstructed lane.
    const host = await startServer(t, [...point(18, -24), 0, typeDraw, ...point(24, -24)]);
    const client = connect(t, host, { room: 'pickup', map: 1 });
    const { id, x, z } = await client.next('init');
    assert.deepEqual([x, z], [18, -24]);
    const inventory = kind === 'grenade' ? 'nades' : 'smokes';

    const spawn = await client.next('pickupSpawn');
    assert.equal(spawn.kind, kind.toUpperCase());
    const before = await client.next('snapshot');
    assert.equal(before.players.find(p => p.id === id)[inventory], 0);
    const target = before.powerups.find(u => u.id === spawn.id);
    assert.deepEqual([target.type, target.x, target.z], [kind, 24, -24]);
    client.send({ type: 'input', keys: { d: true }, ry: 0 });

    const pickup = await client.next('pickup');
    assert.deepEqual([pickup.id, pickup.player, pickup.kind], [spawn.id, id, spawn.kind]);
    client.send({ type: 'input', keys: {}, ry: 0 });
    const after = await client.next('snapshot');
    const player = after.players.find(p => p.id === id);
    assert.equal(player[inventory], 1);
    assert.ok(Math.hypot(player.x - target.x, player.z - target.z) <= 1.41, 'pickup exceeds radius including snapshot rounding');
    assert.ok(!after.powerups.some(u => u.id === pickup.id));

    client.send({ type: 'throw', kind, dir: [0, 0.25, -1] });
    const projectile = await client.next('proj');
    assert.ok(projectile.id);
    assert.deepEqual([projectile.kind, projectile.by, projectile.remaining], [kind, id, 0]);
    const thrown = await client.next('snapshot');
    const owner = thrown.players.find(p => p.id === id);
    assert.equal(owner[inventory], 0);
    assert.ok(Math.hypot(projectile.x - owner.x, projectile.y - owner.y, projectile.z - owner.z) < 0.02,
      'projectile must start at the stopped player');
    const effect = await client.next(kind === 'grenade' ? 'explosion' : 'smoke');
    assert.equal(effect.pid, projectile.id);
    assert.ok([effect.x, effect.y, effect.z].every(Number.isFinite));
  });
}
