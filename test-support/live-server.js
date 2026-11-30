'use strict';

const cluster = require('node:cluster');
const { on, once } = require('node:events');
const assert = require('node:assert/strict');
const WebSocket = require('ws');

if (require.main === module) {
  const { spawns, draw, missingMap } = JSON.parse(process.argv[2]);
  if (missingMap) {
    const moduleId = require.resolve('../server/arena-world'), load = require(moduleId);
    require.cache[moduleId].exports = map => map?.id === missingMap ? Promise.reject(new Error('Missing collider fixture')) : load(map);
  }
  if (spawns.length) {
    const Arena = require('../public/js/arena');
    const spawnPoint = Arena.spawnPoint;
    Arena.spawnPoint = world => {
      if (!spawns.length) return spawnPoint(world);
      const [x, z, expectedY] = spawns.shift();
      const feetY = Arena.supportHeight(x, z, expectedY, world);
      assert.ok(feetY !== null && Math.abs(feetY - expectedY) < 0.02 && Arena.canStand(x, z, feetY, world),
        `fixture has no standing clearance or support at (${x}, ${expectedY}, ${z})`);
      return { x, z, feetY };
    };
  }
  const server = require('../server/server');
  // Control gameplay draws only after Three has generated the scene's UUIDs.
  if (draw !== undefined) server.once('listening', () => { Math.random = () => draw; });
}

async function startServer(t, spawns = [], draw, missingMap) {
  // A cluster worker reports its actual listening port without changing the server.
  cluster.setupPrimary({
    exec: __filename, args: [JSON.stringify({ spawns, draw, missingMap })], execArgv: [],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc']
  });
  const worker = cluster.fork({ PORT: '0' });
  t.after(async () => {
    if (worker.isDead()) return;
    const exited = once(worker, 'exit');
    worker.process.kill();
    await exited;
  });
  const address = await new Promise((resolve, reject) => {
    worker.once('listening', resolve);
    worker.once('error', reject);
    worker.once('exit', (code, signal) => reject(new Error(`Server exited before listening: ${signal || code}`)));
  });
  return `127.0.0.1:${address.port}`;
}

function connect(t, host, query = {}) {
  const ws = new WebSocket(`ws://${host}/?${new URLSearchParams(query)}`);
  const messages = on(ws, 'message', { close: ['close'], signal: t.signal });
  t.after(() => ws.terminate());
  return {
    ws,
    send: msg => ws.send(JSON.stringify(msg)),
    async next(type) {
      for (;;) {
        const { done, value } = await messages.next();
        if (done) throw new Error(`Connection closed waiting for ${type || 'message'}`);
        const msg = JSON.parse(value[0]);
        if (!type || msg.type === type) return msg;
      }
    }
  };
}

module.exports = { connect, startServer };
