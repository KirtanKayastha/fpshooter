'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const config = require('../public/js/game-config');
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
    assert.ok(doc.extensionsRequired.includes('KHR_draco_mesh_compression'));
    assert.ok(doc.meshes.every(m => m.primitives.every(p => p.extensions?.KHR_draco_mesh_compression)));
    const binStart = 28 + bytes.readUInt32LE(12);
    for (const image of doc.images || []) {
      assert.equal(image.mimeType, 'image/webp');
      assert.ok(!image.uri && Number.isInteger(image.bufferView));
      const offset = binStart + (doc.bufferViews[image.bufferView].byteOffset || 0);
      assert.equal(bytes.toString('ascii', offset, offset + 4), 'RIFF');
      assert.equal(bytes.toString('ascii', offset + 8, offset + 12), 'WEBP');
    }
    return doc;
  }
  const guns = ['Rifle', 'SniperRifle', 'Shotgun'];
  const [level, pilot, kit] = await Promise.all([model('arena', 650_000), model('trooper', 1_000_000),
    model('weapons', 40_000), ...guns.map(n => model(`view-${n}`, 80_000))]);
  assert.equal(config.arenaUrl, '/models/arena.glb');
  assert.equal(level.asset.extras.metersPerBlenderUnit, 3);
  for (const name of guns) {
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
  assert.equal(pilot.accessors[body.indices].count / 3, 9000);
  const distant = pilot.nodes.find(n => n.name === 'Distant');
  assert.equal(pilot.skins[distant.skin].inverseBindMatrices, pilot.skins[trooper.skin].inverseBindMatrices);
  const far = pilot.meshes[distant.mesh].primitives[0];
  assert.equal(far.material, body.material);
  assert.deepEqual(Object.keys(far.attributes).sort(), Object.keys(body.attributes).sort());
  assert.equal(pilot.accessors[far.indices].count / 3, 1942);
  assert.ok(pilot.extensionsRequired.includes('EXT_texture_webp'));
  assert.equal(pilot.images.length, 4);
  assert.ok(pilot.textures.every(t => pilot.images[t.extensions?.EXT_texture_webp?.source]));

  const engine = await get('/vendor/three-0.165.0/build/three.module.min.js');
  assert.equal(engine.status, 200);
  assert.match(engine.headers.get('cache-control'), /immutable/);
  await engine.body.cancel();
  for (const name of ['draco_wasm_wrapper.js', 'draco_decoder.wasm', 'draco_decoder.js']) {
    const response = await get(`/vendor/three-0.165.0/addons/libs/draco/gltf/${name}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('cache-control'), /immutable/);
    if (name.endsWith('.wasm')) assert.match(response.headers.get('content-type'), /application\/wasm/);
    await response.body.cancel();
  }
  assert.equal((await get('/3d/sci-fi-soldier-futuristic-combat-trooper.zip')).status, 404);
});
