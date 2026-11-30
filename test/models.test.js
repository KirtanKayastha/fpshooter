'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Arena = require('../public/js/arena');
const { startServer } = require('../test-support/live-server');

test('runtime models load locally, fit their budgets and match the game anchors', async t => {
  const host = await startServer(t, []);
  const get = path => fetch(`http://${host}${path}`);
  async function model(name, budget) {
    const response = await get(`/models/${name}.glb`);
    assert.equal(response.status, 200);
    const bytes = Buffer.from(await response.arrayBuffer());
    assert.ok(bytes.length <= budget, `${name} exceeds its download budget`);
    assert.equal(bytes.toString('ascii', 0, 4), 'glTF');
    assert.equal(bytes.readUInt32LE(4), 2);
    assert.equal(bytes.readUInt32LE(8), bytes.length);
    const doc = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
    assert.ok(doc.buffers.every(b => !b.uri));
    assert.ok((doc.images || []).every(i => !i.uri && Number.isInteger(i.bufferView)));
    return doc;
  }
  const [yard, pilot, kit] = await Promise.all([model('arena', 800 * 1024), model('trooper', 1280 * 1024), model('weapons', 100 * 1024)]);
  assert.equal(yard.nodes.find(n => n.name === 'Yard').extras.half, Arena.HALF);
  for (const [id, props] of Object.entries(Arena.MAP_LAYOUTS)) {
    assert.deepEqual(yard.nodes.find(n => n.name === `Layout${id}`).extras.layout, props);
  }
  for (const name of ['Rifle', 'SniperRifle', 'Shotgun']) {
    const body = kit.nodes.find(n => n.name === name);
    for (const anchor of [body.extras.mount, body.extras.muzzle]) {
      assert.equal(anchor.length, 3);
      assert.ok(anchor.every(Number.isFinite));
    }
    assert.equal(kit.meshes[body.mesh].primitives.length, 1, `${name} should draw in one batch`);
  }
  assert.ok(kit.nodes.some(n => n.name === 'Scope2x'));
  const trooper = pilot.nodes.find(n => n.name === 'Trooper');
  assert.ok(pilot.skins[trooper.skin].joints.length > 0);
  const [body] = pilot.meshes[trooper.mesh].primitives;
  assert.ok(Number.isInteger(body.attributes.JOINTS_0) && Number.isInteger(body.attributes.WEIGHTS_0));
  assert.ok(pilot.accessors[body.indices].count / 3 <= 10000);
  const far = pilot.meshes[pilot.nodes.find(n => n.name === 'Distant').mesh].primitives[0];
  assert.equal(far.attributes.POSITION, body.attributes.POSITION, 'LOD should share the vertex buffer');
  assert.ok(pilot.accessors[far.indices].count / 3 <= 2200);

  const engine = await get('/vendor/three-0.165.0/build/three.module.min.js');
  assert.equal(engine.status, 200);
  assert.match(engine.headers.get('cache-control'), /immutable/);
  await engine.body.cancel();
  assert.equal((await get('/3d/sci-fi-soldier-futuristic-combat-trooper.zip')).status, 404);
});
