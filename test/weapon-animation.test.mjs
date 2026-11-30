import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { Box3, PropertyBinding, Vector3 } from 'three';
import { loadModelFile } from '../server/model-loader.mjs';
import { createWeaponAnimator } from '../public/js/weapon-animation.mjs';

const guns = [['Rifle', 'RifleArmature', 0.1, 1.5], ['SniperRifle', 'SniperRifle ', 1, 2], ['Shotgun', 'ShotgunArmature', 0.95, 2.2]];
const load = name => loadModelFile(new URL(`../public/models/${name}.glb`, import.meta.url));

test('conversion preserves every supplied FBX take, track, time and key value', async () => {
  // Fingerprinted directly from the original FBXs, so this runs without the authoring ZIP.
  const fingerprints = {
    Rifle: 'e8369078a98eb0c71b7b966bbdb0e3580a6991e4eb5a6334cb3eb7609a34b39f',
    Shotgun: '6ff15e371504e498bb5676d6c981c727a461bf04c312ea04dfbeefae4da04da4',
    SniperRifle: '1799452fed2f02811081e755f707b0b6be5f6e4ef988f5e03a69636fca9b4c5b'
  };
  for (const [name] of guns) {
    const { animations } = await load('view-' + name);
    const keys = animations.map(c => [c.name, c.duration, c.tracks.map(t => [t.name, Array.from(t.times), Array.from(t.values)])]);
    assert.equal(createHash('sha256').update(JSON.stringify(keys)).digest('hex'), fingerprints[name], name);
  }
});

const kit = (await load('weapons')).scene;
for (const [name, prefix, cadence, seconds] of guns) test(`${name}: fitted skin, native Shoot/Reload, release and cancellation`, async () => {
  const gltf = await load('view-' + name), { scene, animations } = gltf, ref = kit.getObjectByName(name);
  const meshes = [];
  scene.traverse(o => { if (o.isMesh) meshes.push(o); });
  assert.equal(meshes.length, 1);
  const [mesh] = meshes, geom = mesh.geometry;
  assert.ok(mesh.isSkinnedMesh && !Array.isArray(mesh.material) && mesh.material.vertexColors);
  assert.deepEqual(animations.map(c => c.name).sort(), ['FireWBullet', 'FireWOBullet', 'Reload'].map(n => `${prefix}|${n}`));
  for (const clip of animations) for (const track of clip.tracks) {
    assert.ok(scene.getObjectByName(PropertyBinding.parseTrackName(track.name).nodeName), `unbound ${track.name}`);
  }
  const unit = new Vector3(), normals = geom.attributes.normal;
  for (let i = 0; i < normals.count; i++) assert.ok(Math.abs(unit.fromBufferAttribute(normals, i).length() - 1) < 1e-5);
  const box = new Box3().setFromObject(scene, true), old = new Box3().setFromObject(ref, true);
  assert.ok(box.min.distanceTo(old.min) < 1e-6 && box.max.distanceTo(old.max) < 1e-6, 'same size, orientation and rest fit');
  const anim = createWeaponAnimator(gltf);
  for (const anchor of ['muzzle', 'mount']) {
    const point = new Vector3().fromArray(ref.userData[anchor]);
    assert.deepEqual(scene.userData[anchor], ref.userData[anchor]);
    assert.ok(anim.frame.localToWorld(point.clone()).distanceTo(point) < 1e-6);
  }

  const pose = () => {
    scene.updateMatrixWorld(true);
    return Array.from({ length: geom.attributes.position.count }, (_, i) => mesh.getVertexPosition(i, new Vector3()));
  };
  const difference = (a, b) => Math.max(...a.map((v, i) => v.distanceTo(b[i])));
  const rest = pose(), control = scene.getObjectByName('Control'), part = scene.getObjectByName(name === 'Shotgun' ? 'Reload' : 'Magazine');
  const shoot = animations.find(c => c.name.endsWith('|FireWOBullet')), reload = animations.find(c => c.name.endsWith('|Reload'));
  const positionAt = (clip, node, progress) => new Vector3().fromArray(clip.tracks.find(t => t.name === node.name + '.position')
    .createInterpolant().evaluate(clip.duration * progress));
  anim.shoot(cadence);
  anim.release(); // A tap released before the next render must still show the native impulse.
  anim.update(Math.min(shoot.duration, cadence) / 2);
  assert.ok(control.position.distanceTo(positionAt(shoot, control, 0.5)) < 1e-5);
  assert.ok(difference(pose(), rest) > 0.005, 'Shoot must actually move rendered vertices');
  anim.update(0.5);
  assert.ok(difference(pose(), rest) < 1e-6, 'release returns to rest');
  anim.shoot(cadence); anim.release(); anim.update(Math.min(shoot.duration, cadence));
  assert.ok(difference(pose(), rest) > 0.005, 'a long first frame cannot skip the entire shot');
  anim.reset();

  anim.reload(seconds);
  anim.update(seconds / 2);
  assert.ok(part.position.distanceTo(positionAt(reload, part, 0.5)) < 1e-5, 'native action follows the gameplay duration');
  assert.ok(difference(pose(), rest) > 0.005, 'Reload must actually move rendered vertices');
  anim.update(0.01, 0.72);
  assert.ok(part.position.distanceTo(positionAt(reload, part, 0.72)) < 1e-5, 'late load or slow frame stays on the timer');
  anim.idle(); anim.update(0.12);
  assert.ok(difference(pose(), rest) < 1e-6, 'cancelled reload fades out');
  anim.reload(seconds); anim.update(seconds / 2); anim.reset();
  assert.ok(difference(pose(), rest) < 1e-6, 'holstered rig cannot resume a stale action');
});
