'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { connect, startServer } = require('../test-support/live-server');

test('a full rifle magazine is followed by a reload gap', { timeout: 15000 }, async t => {
  const host = await startServer(t, [[-3.9, 21, 3.15]]);
  const client = connect(t, host);
  const { id, feetY } = await client.next('init');
  const { players } = await client.next('snapshot');
  const self = players.find(p => p.id === id);
  assert.ok(Math.abs(self.feetY - feetY) <= 0.02, 'initial snapshot should stand at spawn height');
  const shot = { type: 'shoot', slot: 1, dir: [0, 0, -1] };
  const timer = setInterval(() => client.send(shot), 130);
  t.after(() => clearInterval(timer));

  const times = [];
  while (times.length < 32) {
    const msg = await client.next('shot');
    assert.equal(msg.by, id);
    assert.equal(msg.slot, 1);
    assert.deepEqual(msg.start, [self.x, self.y, self.z], 'stationary shots must start at the reported eye');
    times.push(performance.now());
  }
  const cadence = times[29] - times[28];
  const reload = times[30] - times[29];
  assert.ok(cadence < 500, `pre-reload cadence was ${cadence} ms`);
  assert.ok(reload >= 1400 && reload < 3000, `reload gap was ${reload} ms`);
});
