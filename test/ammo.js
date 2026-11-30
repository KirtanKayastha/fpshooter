'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { connect, point, startServer } = require('../test-support/live-server');

test('a full rifle magazine is followed by a reload gap', { timeout: 15000 }, async t => {
  const host = await startServer(t, [...point(8, -24), 0]);
  const client = connect(t, host);
  const { id, x, z } = await client.next('init');
  const shot = { type: 'shoot', slot: 1, origin: [x, 1.7, z], dir: [0, 0, -1] };
  const timer = setInterval(() => client.send(shot), 130);
  t.after(() => clearInterval(timer));

  const times = [];
  while (times.length < 32) {
    const msg = await client.next('shot');
    assert.equal(msg.by, id);
    assert.equal(msg.slot, 1);
    times.push(performance.now());
  }
  const cadence = times[29] - times[28];
  const reload = times[30] - times[29];
  assert.ok(cadence < 500, `pre-reload cadence was ${cadence} ms`);
  assert.ok(reload >= 1400 && reload < 3000, `reload gap was ${reload} ms`);
});
