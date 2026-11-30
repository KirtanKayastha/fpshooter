import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { loadModelFile } from '../server/model-loader.mjs';
import { clone } from 'three/addons/utils/SkeletonUtils.js';
import { createCharacterAnimator, createClipLibrary, loadOptionalMixamo } from '../public/js/character-animation.mjs';
import config from '../public/js/game-config.js';

const pilot = await loadModelFile(new URL('../public/models/trooper.glb', import.meta.url));

test('the distant tier can use the same animated skeleton without borrowing near-tier vertices', () => {
  const root = clone(pilot.scene), mesh = root.getObjectByName('Trooper');
  mesh.geometry = pilot.scenes[1].getObjectByName('Distant').geometry;
  const { position, skinIndex, skinWeight, normal, tangent, uv } = mesh.geometry.attributes;
  for (const attr of [skinIndex, skinWeight, normal, tangent, uv]) assert.equal(attr.count, position.count);
  const bounds = () => new THREE.Box3().setFromObject(root, true);
  const standing = bounds();
  assert.ok(Math.abs(standing.min.y) < 0.001 && Math.abs(standing.max.y - config.height) < 0.005);
  const animator = createCharacterAnimator(root, createClipLibrary(pilot, config.walkSpeed), config);
  for (let i = 0; i < 100; i++) animator.update(.025, { dead: true });
  assert.ok(bounds().max.y < standing.max.y - 0.5, 'the distant mesh must follow the falling skeleton');
  animator.dispose();
});

test('the 1.8 m trooper crossfades, paces feet by measured speed, and holds Death until reset', () => {
  assert.deepEqual(pilot.animations.map(c => c.name), []);
  assert.deepEqual(pilot.scene.userData.sourceClips, []);
  const local = clone(pilot.scene), bounds = new THREE.Box3().setFromObject(local, true);
  assert.ok(Math.abs(bounds.max.y - bounds.min.y - config.height) < 0.001);
  const library = createClipLibrary(pilot, config.walkSpeed), anim = createCharacterAnimator(local, library, config);
  anim.update(1/60, { speed: 0 });
  const idle = anim.action;
  assert.equal(anim.state, 'Idle');
  anim.update(.05, { speed: 4.5 });
  assert.equal(anim.state, 'Run');
  assert.ok(idle.getEffectiveWeight() > 0 && anim.action.getEffectiveWeight() > 0);
  anim.update(.3, { speed: 7 });
  assert.equal(anim.action.getEffectiveTimeScale(), 7 / 4.5);
  anim.update(.21, { speed: 0 });
  assert.equal(anim.state, 'Idle');
  for (let i = 0; i < 100; i++) anim.update(.025, { dead: true });
  assert.equal(anim.state, 'Death');
  assert.equal(anim.action.time, anim.action.getClip().duration);
  assert.ok(anim.action.paused);
  assert.ok(local.getObjectByName('Hips').position.y < 0.3);
  anim.reset(); anim.update(.1, { speed: 0 });
  assert.equal(anim.state, 'Idle');
  assert.ok(local.getObjectByName('Hips').position.y > 0.7);
  anim.dispose();
});

test('a planted boot stays within a millimetre while the player walks or sprints forward', () => {
  const library = createClipLibrary(pilot, config.walkSpeed);
  for (const speed of [config.walkSpeed, config.sprintSpeed]) {
    const root = clone(pilot.scene), animator = createCharacterAnimator(root, library, config);
    const boot = root.getObjectByName('BootR');
    animator.update(0.04, { speed });
    const planted = boot.getWorldPosition(new THREE.Vector3());
    animator.update(0.04, { speed });
    root.position.z -= speed * 0.04;
    assert.ok(boot.getWorldPosition(new THREE.Vector3()).distanceTo(planted) < 0.001);
    animator.dispose();
  }
});

test('optional centimetre-scale Y Bot motion retargets onto the actual trooper without moving its game root', async () => {
  const source = new THREE.Group();
  function add(parent, name, x, y) {
    const bone = new THREE.Bone(); bone.name = 'mixamorig' + name; bone.position.set(x, y, 0); parent.add(bone); return bone;
  }
  const hip = add(source, 'Hips', 0, 100);
  for (const [side, sign] of [['Right',-1],['Left',1]]) {
    const thigh = add(hip, side+'UpLeg', sign*10, -5);
    add(add(thigh, side+'Leg', 0, -45), side+'Foot', 0, -43);
  }
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1,0,0), 0.65);
  source.animations = [new THREE.AnimationClip('mixamo.com', 1, [
    new THREE.VectorKeyframeTrack('mixamorigHips.position', [0,.5,1], [0,100,0, 0,106,50, 0,100,100]),
    new THREE.QuaternionKeyframeTrack('mixamorigRightUpLeg.quaternion', [0,.5,1], [0,0,0,1, ...q.toArray(), 0,0,0,1])
  ])];
  const library = createClipLibrary(pilot, config.walkSpeed);
  await loadOptionalMixamo(library, pilot.scene, async url => url.endsWith('/Run.fbx') ? source : null);
  assert.deepEqual(library.sources, { Idle:'generated', Run:'retargeted Mixamo', Death:'generated' });
  const root = clone(pilot.scene), anim = createCharacterAnimator(root, library, config);
  const thigh = root.getObjectByName('ThighR'), neutral = thigh.quaternion.clone();
  const hips = root.getObjectByName('Hips'), y = hips.position.y, z = hips.position.z;
  anim.update(.5, { speed: library.runSpeed });
  assert.ok(thigh.quaternion.angleTo(neutral) > .5);
  assert.ok(hips.position.y > y + .02 && hips.position.y < y + .09, 'convert cm motion to metres');
  assert.ok(Math.abs(hips.position.z - z) < 1e-5, 'do not apply Mixamo root locomotion twice');
  assert.deepEqual(root.position.toArray(), [0,0,0]);
  anim.dispose();
});
