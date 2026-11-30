'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const { HALF, MAP_LAYOUTS } = require('../public/js/arena');

test('the rendered arena closes every authoritative cover face without blocking open ground', async () => {
  const { Raycaster, Vector3 } = await import('three');
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
  const bytes = await fs.readFile(path.join(__dirname, '../public/models/arena.glb'));
  const { scene } = await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length), '');
  const ray = new Raycaster(), origin = new Vector3(), dir = new Vector3();
  function hit(mesh, at, along, far) {
    ray.set(origin.fromArray(at), dir.fromArray(along));
    ray.far = far;
    return ray.intersectObject(mesh, false)[0]?.distance ?? Infinity;
  }

  const yard = scene.getObjectByName('Yard');
  for (let x = -HALF + 1; x < HALF; x += 4) {
    for (let z = -HALF + 1; z < HALF; z += 4) {
      assert.ok(Math.abs(hit(yard, [x, 20, z], [0, -1, 0], 21) - 20) < .02, `unexpected architecture at ${x},${z}`);
    }
  }
  for (const [id, boxes] of Object.entries(MAP_LAYOUTS)) {
    const mesh = scene.getObjectByName('Layout' + id);
    for (const [x, z, w, d, h] of boxes) {
      const center = [x, h / 2, z], span = [w, h, d];
      for (let axis = 0; axis < 3; axis++) {
        for (const sign of [-1, 1]) {
          if (axis === 1 && sign < 0) continue; // The underside is on the floor.
          for (const u of [.01, .5, .99]) for (const v of [.01, .5, .99]) {
            const at = center.slice(), along = [0, 0, 0];
            const a = (axis + 1) % 3, b = (axis + 2) % 3;
            at[a] += (u - .5) * span[a];
            at[b] += (v - .5) * span[b];
            at[axis] += sign * (span[axis] / 2 + .1);
            along[axis] = -sign;
            assert.ok(Math.abs(hit(mesh, at, along, .135) - .1) < .034, `map ${id}: open cover face at ${at}`);
          }
        }
      }
    }
  }
});
