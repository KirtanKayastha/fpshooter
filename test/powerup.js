'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { connect, startServer } = require('../test-support/live-server');

for (const [kind, typeDraw] of [['grenade', 0.2], ['smoke', 0.35]]) {
  test(`${kind} pickup updates inventory and produces its projectile and effect`, { timeout: 25000 }, async t => {
    // Cube.004's upper deck has an open eastbound lane and a room directly underneath.
    const below = [-1.35, 21, 0], start = [-6.15, 21, 3.15], end = [-1.35, 21, 3.15];
    const host = await startServer(t, [below, start, end], typeDraw);
    const downstairs = connect(t, host, { room: 'pickup', map: 1 });
    const lower = await downstairs.next('init');
    assert.equal(lower.arena, '/models/arena.glb');
    assert.ok(Math.abs(lower.feetY - below[2]) < 0.02);
    const client = connect(t, host, { room: 'pickup', map: 2 });
    const { id, x, z, feetY } = await client.next('init');
    assert.deepEqual([x, z], start.slice(0, 2));
    assert.ok(Math.abs(feetY - start[2]) < 0.02);
    const inventory = kind === 'grenade' ? 'nades' : 'smokes';

    const spawn = await client.next('pickupSpawn');
    assert.equal(spawn.kind, kind.toUpperCase());
    assert.ok(Math.abs(spawn.feetY - end[2]) < 0.02);
    const before = await client.next('snapshot');
    assert.equal(before.players.find(p => p.id === id)[inventory], 0);
    const target = before.powerups.find(u => u.id === spawn.id);
    assert.ok(target, 'the player directly below must not collect through the deck');
    assert.deepEqual([target.type, target.x, target.z], [kind, end[0], end[1]]);
    assert.ok(Math.abs(target.feetY - end[2]) < 0.02);
    client.send({ type: 'input', keys: { d: true }, ry: 0, sprint: false, ads: false, crouch: 0 });

    const pickup = await client.next('pickup');
    assert.deepEqual([pickup.id, pickup.player, pickup.kind], [spawn.id, id, spawn.kind]);
    client.send({ type: 'input', keys: {}, ry: 0 });
    const after = await client.next('snapshot');
    const player = after.players.find(p => p.id === id);
    assert.equal(player[inventory], 1);
    assert.equal(after.players.find(p => p.id === lower.id)[inventory], 0);
    assert.ok(Math.hypot(player.x - target.x, player.feetY - target.feetY, player.z - target.z) <= 1.41,
      'pickup exceeds radius including snapshot rounding');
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
