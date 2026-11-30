'use strict';

const cluster = require('node:cluster');
const { on, once } = require('node:events');
const WebSocket = require('ws');

if (require.main === module) {
  require('../server/server');
  // Set the fixture draws after dependencies load, before the first connection.
  const draws = JSON.parse(process.argv[2]);
  Math.random = () => draws.shift() ?? 0.875;
}

function point(x, z) {
  // The spawn sampler maps each draw to [-26, 26].
  return [(x + 26) / 52, (z + 26) / 52];
}

async function startServer(t, draws) {
  // A cluster worker reports its actual listening port without changing the server.
  cluster.setupPrimary({
    exec: __filename, args: [JSON.stringify(draws)], execArgv: [],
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

module.exports = { connect, point, startServer };
