'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const MeshWorld = require('../public/js/mesh-world');

test('renderer and collider agree on the full original scene, its dimensions and its separate storeys', async () => {
  const { Box3, Raycaster, Vector3 } = await import('three');
  const { loadModelFile } = await import('../server/model-loader.mjs');
  const { scene, parser } = await loadModelFile(require.resolve('../public/models/arena.glb'));
  const world = MeshWorld.fromScene(scene), box = new Box3().setFromObject(scene, true);
  const doc = parser.json;
  assert.equal(doc.asset.extras.source, 'source/map.blend');
  assert.equal(doc.asset.extras.sha256, '6a2458281a15599f01e29f38dc9b71c91e17b8003876dbb7efcadf8877ff98a5');
  assert.equal(doc.meshes[0].extras.sourceObjects.length, 228);
  assert.deepEqual(doc.materials.map(m => m.name), ['0','1','2','3','3.005','3.010','3.015','4','5','A','barier','blue','plane','stair']);
  let triangles = 0;
  scene.traverse(mesh => { if (mesh.isMesh) triangles += mesh.geometry.index.count / 3; });
  assert.equal(triangles, 58780);
  assert.deepEqual(box.min.toArray(), world.bounds.min);
  assert.deepEqual(box.max.toArray(), world.bounds.max);
  assert.ok(box.getSize(new Vector3()).distanceTo(new Vector3(25.5, 12.15, 49.2)) < 0.001);
  const ray = new Raycaster();
  for (const [origin, direction, expected] of [
    [[-0.24, 1.65, -17.76], [0, 0, 1], 4.86], // column obj.049
    [[-3.9, 1, 21], [0, -1, 0], 1],           // warehouse ground floor
    [[-3.9, 1, 21], [0, 1, 0], 1.85],          // underside of the deck
    [[-3.9, 4, 21], [0, -1, 0], 0.85],         // top of the same deck
    [[11.4, 2, 6], [0, -1, 0], 0.485]          // sloping ramp, not a box
  ]) {
    ray.set(new Vector3(...origin), new Vector3(...direction));
    const rendered = ray.intersectObject(scene, true)[0];
    assert.ok(rendered && Math.abs(rendered.distance - expected) < 0.001, `art at ${origin}`);
    assert.ok(Math.abs(world.raycast(origin, direction, 50) - rendered.distance) < 1e-5, `collision at ${origin}`);
  }
});

test('collision follows nested world transforms and retains outward normals under reflection', async () => {
  const { BufferGeometry, Float32BufferAttribute, Group, Mesh } = await import('three');
  const parent = new Group(), scene = new Group();
  parent.position.set(10, 2, -5);
  parent.rotation.y = Math.PI / 2;
  parent.add(scene);
  scene.position.y = 1;
  scene.scale.x = -2;
  const floor = [0, 0, 0, 0, 0, 2, 2, 0, 0];
  const unindexed = new BufferGeometry().setAttribute('position', new Float32BufferAttribute(floor, 3));
  const indexed = new BufferGeometry().setAttribute('position', new Float32BufferAttribute([
    ...floor, 0, 20, 0, 0, 20, 2, 2, 20, 0
  ], 3));
  indexed.setIndex([3, 4, 5, 2, 0, 1]);
  indexed.setDrawRange(3, 3);
  const deck = new Mesh(indexed);
  deck.position.y = 3;
  const hidden = deck.clone();
  hidden.visible = false;
  hidden.position.y = 10;
  scene.add(new Mesh(unindexed), deck, hidden);

  const world = MeshWorld.fromScene(scene);
  assert.deepEqual(world.column(10.5, -4), [{ y: 3, ny: 1 }, { y: 6, ny: 1 }]);
  assert.equal(world.raycast([10.5, 8, -4], [0, -1, 0], 20), 2);
  assert.equal(world.raycast([0.5, 8, 0.5], [0, -1, 0], 20), 20);
  assert.equal(world.bounds.max[1], 6);
});
