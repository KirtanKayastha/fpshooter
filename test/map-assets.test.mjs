import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import maps from '../public/js/maps.js';

const asset = path => new URL('../public' + path, import.meta.url);
test('each selectable map declares local assets, valid navigation links, lighting and capacity', async () => {
  assert.deepEqual(maps.list.slice(0, 2).map(m => m.id), ['arena', 'stadium']);
  assert.equal(new Set(maps.list.map(m => m.id)).size, maps.list.length);
  for (const map of maps.list) {
    assert.equal(maps.get(map.id), map);
    for (const path of new Set([map.thumbnail, map.model, map.mobileModel, map.collider])) {
      assert.match(path, /^\/(maps|models)\//); await access(asset(path));
    }
    assert.ok(map.name && map.description && map.maxPlayers > map.maxBots && map.maxBots >= 0);
    assert.ok([...map.spawns, ...map.waypoints].every(p => p.length === 3 && p.every(Number.isFinite)));
    assert.ok(map.links.every(([a,b]) => a !== b && map.waypoints[a] && map.waypoints[b]));
    assert.ok(map.lighting.fog[0] < map.lighting.fog[1]);
  }
});

test('stadium tiers are authored, self-contained Draco/WebP files with distinct mobile budgets', async () => {
  const stadium = maps.get('stadium');
  const stats = await Promise.all([stadium.model, stadium.mobileModel].map(async (path, index) => {
    const bytes = await readFile(asset(path));
    assert.equal(bytes.toString('ascii', 0, 4), 'glTF');
    const j = JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)));
    assert.ok(bytes.length < (index ? 25e6 : 50e6));
    assert.ok(!j.cameras?.length && !j.extensions?.KHR_lights_punctual && !j.buffers.some(b => b.uri));
    assert.equal(j.asset.extras.sourceSha256, '7b2ed6ebb9f58055c07f0fd8283cbbd305acecba3eb63fe4633c74aaee117690');
    assert.ok(j.images.length && j.images.every(i => i.mimeType === 'image/webp' && i.bufferView != null && !i.uri));
    const primitives = j.meshes.flatMap(m => m.primitives);
    assert.ok(primitives.every(p => p.extensions?.KHR_draco_mesh_compression));
    return [bytes.length, primitives.reduce((sum,p) => sum + j.accessors[p.indices].count / 3, 0)];
  }));
  assert.ok(stats[1][0] < stats[0][0] && stats[1][1] < stats[0][1]);
  assert.notEqual(stadium.model, stadium.collider); assert.notEqual(stadium.mobileModel, stadium.collider);
});
