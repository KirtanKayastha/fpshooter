import * as THREE from 'three';

const states = ['Idle', 'Run', 'Death'];
const xAxis = new THREE.Vector3(1, 0, 0), yAxis = new THREE.Vector3(0, 1, 0);
const clamp = THREE.MathUtils.clamp;

function legChains(root) {
  return ['R', 'L'].map(side => {
    const thigh = root.getObjectByName('Thigh' + side), shin = root.getObjectByName('Shin' + side);
    const boot = root.getObjectByName('Boot' + side), a = shin.position, b = boot.position;
    return { thigh, shin, boot, l1: Math.hypot(a.y, a.z), l2: Math.hypot(b.y, b.z),
      upper: Math.atan2(-a.z, -a.y), lower: Math.atan2(-b.z, -b.y), height: -a.y - b.y, depth: -a.z - b.z };
  });
}

function bendLeg(leg, down, forward) {
  const { l1, l2 } = leg, d = clamp(Math.hypot(down, forward), Math.abs(l1 - l2) + 0.0001, l1 + l2 - 0.0001);
  const upper = Math.atan2(forward, down) + Math.acos(clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1));
  const knee = Math.acos(clamp((d * d - l1 * l1 - l2 * l2) / (2 * l1 * l2), -1, 1));
  return [upper - leg.upper, leg.upper - leg.lower - knee];
}

// These are new clips authored for the field rig, not animations recovered from the OBJ.
function generatedClips(root, walkSpeed) {
  const hips = root.getObjectByName('Hips'), legs = legChains(root), rest = hips.position;
  function rotation(name, times, angles) {
    const neutral = root.getObjectByName(name).quaternion;
    const values = angles.flatMap(([x, y = 0, z = 0]) => neutral.clone().multiply(
      new THREE.Quaternion().setFromEuler(new THREE.Euler(x, y, z))).toArray());
    return new THREE.QuaternionKeyframeTrack(name + '.quaternion', times, values);
  }
  const positions = (times, offsets) => new THREE.VectorKeyframeTrack('Hips.position', times,
    offsets.flatMap(([x, y, z]) => [rest.x + x, rest.y + y, rest.z + z]));
  const breath = [0, 0.8, 1.35, 2.4];
  const Idle = new THREE.AnimationClip('Idle', 2.4, [
    rotation('Spine', breath, [[0], [-0.019, 0.013, 0.006], [-0.016, 0.008, 0.004], [0]]),
    rotation('Helmet', breath, [[0], [0.012, -0.009], [0.009, -0.006], [0]])
  ]);

  const duration = 0.6, contact = 0.28, frames = 40;
  const times = Array.from({ length: frames + 1 }, (_, i) => i / frames * duration);
  const drops = times.map((_, i) => 0.115 + 0.023 * Math.sin(Math.PI * 4 * i / frames));
  const stride = Math.min(0.38, walkSpeed * duration * contact / 2);
  const gait = [positions(times, drops.map(drop => [0, -drop, 0])),
    rotation('Spine', times, times.map((_, i) => [-0.10, 0.047 * Math.cos(i * Math.PI * 2 / frames)]))];
  for (const [index, leg] of legs.entries()) {
    const upper = [], knee = [], ankle = [];
    for (let i = 0; i <= frames; i++) {
      const p = (i / frames + index * 0.5) % 1, swing = clamp((p - contact) / (1 - contact), 0, 1);
      const reach = stride * (p < contact ? 1 - 2 * p / contact : 2 * swing * swing * (3 - 2 * swing) - 1);
      const lift = 0.23 * Math.sin(swing * Math.PI) ** 2;
      const [a, b] = bendLeg(leg, leg.height - drops[i] - lift, leg.depth + reach);
      upper.push([a]); knee.push([b]); ankle.push([-a - b - 0.32 * Math.sin(swing * Math.PI * 2)]);
    }
    gait.push(rotation(leg.thigh.name, times, upper), rotation(leg.shin.name, times, knee), rotation(leg.boot.name, times, ankle));
  }
  const Run = new THREE.AnimationClip('Run', duration, gait);

  const fall = [0, 0.14, 0.38, 0.67, 0.86, 1.12];
  const collapse = [positions(fall, [[0, 0, 0], [0, -0.035, 0.025], [0.025, -0.21, 0.16],
    [0.045, 0.21 - rest.y, 0.48], [0.05, 0.235 - rest.y, 0.53], [0.05, 0.20 - rest.y, 0.54]]),
    rotation('Hips', fall, [[0], [0.13], [0.52, 0.04, 0.05], [1.47, 0.06, 0.10], [1.62, 0.06, 0.10], [1.54, 0.06, 0.10]]),
    rotation('Spine', fall, [[0], [0.06], [0.18], [-0.13], [-0.04], [0]]),
    rotation('Helmet', fall, [[0], [0.12], [-0.18], [-0.30], [-0.07, 0.17], [-0.08, 0.22]])];
  for (const [i, leg] of legs.entries()) {
    const s = i ? -1 : 1;
    collapse.push(rotation(leg.thigh.name, fall, [[0], [0.22], [0.58, 0, s * 0.09], [0.38], [0.15], [0.07, 0, s * 0.13]]),
      rotation(leg.shin.name, fall, [[0], [-0.39], [-1], [-0.79], [-0.42], [-0.21]]),
      rotation('UpperArm' + (i ? 'L' : 'R'), fall, [[0], [-0.07], [-0.19, 0, s * 0.30],
        [0.18, 0, s * 0.54], [0.07, 0, s * 0.45], [0.10, 0, s * 0.47]]));
  }
  return { Idle, Run, Death: new THREE.AnimationClip('Death', fall.at(-1), collapse) };
}

function stateFor(name) {
  const n = name.toLowerCase();
  return /death|dying/.test(n) ? 'Death' : /running|run/.test(n) ? 'Run' : /idle/.test(n) ? 'Idle' : null;
}

// For an in-place take, the planted foot travels backwards by the distance the root should travel.
function contactSpeed(template, clip, fallback) {
  const root = template.clone(), mixer = new THREE.AnimationMixer(root);
  const boots = ['BootR', 'BootL'].map(n => root.getObjectByName(n));
  const previous = boots.map(() => new THREE.Vector3()), point = new THREE.Vector3();
  const samples = [[], []], heights = [Infinity, Infinity];
  const steps = Math.max(12, Math.ceil(clip.duration * 45)), dt = clip.duration / steps;
  const action = mixer.clipAction(clip).setLoop(THREE.LoopOnce, 1);
  action.clampWhenFinished = true;
  action.play();
  for (let i = 0; i <= steps; i++) {
    mixer.update(i ? dt : 0);
    boots.forEach((boot, j) => {
      boot.getWorldPosition(point);
      heights[j] = Math.min(heights[j], point.y);
      if (i) samples[j].push([Math.max(previous[j].y, point.y), (point.z - previous[j].z) / dt]);
      previous[j].copy(point);
    });
  }
  mixer.stopAllAction(); mixer.uncacheRoot(root);
  const speeds = samples.flatMap((s, j) => s.filter(([y, v]) => y < heights[j] + 0.065 && v > 0.2).map(s => s[1])).sort((a, b) => a - b);
  return speeds.length >= 3 ? speeds[Math.floor(speeds.length / 2)] : fallback;
}

export function createClipLibrary(gltf, walkSpeed) {
  const embedded = gltf.animations, clips = generatedClips(gltf.scene, walkSpeed);
  const sources = { Idle: 'generated', Run: 'generated', Death: 'generated' };
  console.info('[Trooper] OBJ source clips:', JSON.stringify(gltf.scene.userData.sourceClips),
    'GLB embedded clips:', JSON.stringify(embedded.map(clip => clip.name)));
  for (const clip of embedded) {
    const state = stateFor(clip.name);
    if (state && clip.duration > 0 && clip.tracks.length && sources[state] !== 'embedded') {
      clips[state] = clip;
      sources[state] = 'embedded';
    }
  }
  console.info('[Trooper] Initial playback states:', JSON.stringify(sources));
  return { clips, sources, runSpeed: sources.Run === 'embedded' ? contactSpeed(gltf.scene, clips.Run, walkSpeed) : walkSpeed };
}

function bindWorlds(root) {
  const matrices = new Map();
  root.updateWorldMatrix(true, true);
  root.traverse(node => {
    if (node.isSkinnedMesh) node.skeleton.bones.forEach((bone, i) => {
      matrices.set(bone, node.skeleton.boneInverses[i].clone().invert());
    });
  });
  // Animation-only FBXs can carry a rest hierarchy instead of skin clusters.
  return node => matrices.get(node) || node.matrixWorld;
}

// Sample the source hierarchy (including unmapped Spine1/2, Neck, shoulders and armature root).
// Transfer bind-relative WORLD rotations, then solve LOCAL keys in the target parent frame.
export function retargetMixamo(source, clip, template, state) {
  if (!clip?.tracks.length || !(clip.duration > 0)) throw new Error('No animation take');
  const src = new Map();
  const boneName = name => name.split(/[|:]/).at(-1).replace(/^mixamorig\d*[_:]?/i, '');
  source.traverse(node => { if (node.isBone) src.set(boneName(node.name), node); });
  const target = template.clone(), get = name => target.getObjectByName(name);
  const sBind = bindWorlds(source), tBind = bindWorlds(template);
  const targetBind = name => tBind(template.getObjectByName(name));
  const pos = matrix => new THREE.Vector3().setFromMatrixPosition(matrix);
  const quat = matrix => new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().extractRotation(matrix));
  const sourceHips = src.get('Hips'), hips = get('Hips');
  if (!sourceHips || !['LeftUpLeg', 'RightUpLeg', 'LeftFoot', 'RightFoot'].every(name => src.has(name))) {
    throw new Error('Expected the Mixamo Y Bot hips, legs and feet');
  }
  if (!clip.tracks.some(track => src.has(boneName(THREE.PropertyBinding.parseTrackName(track.name).nodeName || '')))) {
    throw new Error('Take does not animate the Y Bot skeleton');
  }

  const srcPos = name => pos(sBind(src.get(name))), dstPos = name => pos(targetBind(name));
  const right = srcPos('RightUpLeg').sub(srcPos('LeftUpLeg')), targetRight = dstPos('ThighR').sub(dstPos('ThighL'));
  const facing = new THREE.Quaternion().setFromAxisAngle(yAxis, Math.atan2(right.z, right.x) - Math.atan2(targetRight.z, targetRight.x));
  const sourceRest = srcPos('Hips'), targetRest = dstPos('Hips');
  const sourceLeg = sourceRest.y - (srcPos('LeftFoot').y + srcPos('RightFoot').y) / 2;
  const meters = (targetRest.y - (dstPos('BootL').y + dstPos('BootR').y) / 2) / sourceLeg;
  if (!(meters > 0 && Number.isFinite(meters))) throw new Error('Expected an upright Y Bot bind pose');

  const map = [['Hips', 'Hips'], [src.has('Spine2') ? 'Spine2' : src.has('Spine1') ? 'Spine1' : 'Spine', 'Spine'], ['Head', 'Helmet']];
  for (const [side, suffix] of [['Right', 'R'], ['Left', 'L']]) {
    map.push([side + 'UpLeg', 'Thigh' + suffix], [side + 'Leg', 'Shin' + suffix], [side + 'Foot', 'Boot' + suffix]);
    // While alive both hands stay on the stock. A dead actor no longer holds the weapon.
    if (state === 'Death') map.push([side + 'Arm', 'UpperArm' + suffix, side + 'ForeArm', 'Forearm' + suffix],
      [side + 'ForeArm', 'Forearm' + suffix, side + 'Hand', 'Hand' + suffix], [side + 'Hand', 'Hand' + suffix]);
  }
  const pairs = map.filter(([name]) => src.has(name)).map(([name, dest, child, targetChild]) => {
    const node = src.get(name), bone = get(dest), ref = quat(targetBind(dest));
    if (child && src.has(child)) {
      // Y Bot binds in a T-pose; the pilot's unposed arm mesh is an A-pose.
      ref.premultiply(new THREE.Quaternion().setFromUnitVectors(dstPos(targetChild).sub(dstPos(dest)).normalize(),
        srcPos(child).sub(srcPos(name)).normalize().applyQuaternion(facing)));
    }
    const offset = quat(sBind(node)).invert().multiply(facing.clone().invert()).multiply(ref);
    return { node, bone, offset, values: [] };
  });

  const mixer = new THREE.AnimationMixer(source), action = mixer.clipAction(clip);
  action.setLoop(THREE.LoopOnce, 1).clampWhenFinished = true;
  action.play();
  const frames = Math.ceil(clip.duration * 30), times = [], positions = [];
  const q = new THREE.Quaternion(), parentQ = new THREE.Quaternion(), hipPos = new THREE.Vector3(), first = new THREE.Vector3();
  try {
    for (let i = 0; i <= frames; i++) {
      const t = i / frames * clip.duration;
      mixer.update(i ? t - times[i - 1] : 0);
      times.push(t);
      sourceHips.getWorldPosition(hipPos);
      if (!i) first.copy(hipPos);
      hipPos.set(state === 'Death' ? hipPos.x - first.x : 0, hipPos.y - sourceRest.y, state === 'Death' ? hipPos.z - first.z : 0);
      hipPos.applyQuaternion(facing).multiplyScalar(meters).add(targetRest);
      positions.push(...hips.parent.worldToLocal(hipPos).toArray());
      for (const { node, bone, offset, values } of pairs) {
        node.getWorldQuaternion(q).premultiply(facing).multiply(offset);
        bone.quaternion.copy(bone.parent.getWorldQuaternion(parentQ).invert().multiply(q)).normalize();
        values.push(...bone.quaternion.toArray());
      }
    }
  } finally {
    mixer.stopAllAction();
    mixer.uncacheRoot(source);
  }
  return new THREE.AnimationClip(state, clip.duration, [new THREE.VectorKeyframeTrack('Hips.position', times, positions),
    ...pairs.map(({ bone, values }) => new THREE.QuaternionKeyframeTrack(bone.name + '.quaternion', times, values))]).optimize();
}

async function readFbx(url) {
  const response = await fetch(url);
  if (response.status === 204 || response.status === 404) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const [{ FBXLoader }, bytes] = await Promise.all([import('three/addons/loaders/FBXLoader.js'), response.arrayBuffer()]);
  return new FBXLoader().parse(bytes, url.slice(0, url.lastIndexOf('/') + 1));
}

export async function loadOptionalMixamo(library, template, load = readFbx) {
  await Promise.all(states.map(async state => {
    const url = `/animations/mixamo/${state}.fbx`;
    try {
      const fbx = await load(url);
      if (!fbx) return;
      console.info(`[Trooper] ${url} source takes:`, JSON.stringify(fbx.animations.map(clip => clip.name)));
      if (library.sources[state] === 'embedded') return;
      const clip = fbx.animations.find(clip => stateFor(clip.name) === state) || fbx.animations[0];
      library.clips[state] = retargetMixamo(fbx, clip, template, state);
      if (state === 'Run') library.runSpeed = contactSpeed(template, library.clips.Run, library.runSpeed);
      library.sources[state] = 'retargeted Mixamo';
    } catch (error) {
      console.warn(`[Trooper] ${url}: ${error.message}; keeping ${library.sources[state]} ${state}.`);
    }
  }));
  console.info('[Trooper] Playback states:', JSON.stringify(library.sources));
}

export function createCharacterAnimator(root, library, config) {
  const mixer = new THREE.AnimationMixer(root), get = name => root.getObjectByName(name);
  const hips = get('Hips'), spine = get('Spine'), head = get('Helmet'), aim = get('Aim'), socket = get('RifleSocket');
  const legs = legChains(root), layered = [hips, spine, head, aim, ...legs.flatMap(leg => [leg.thigh, leg.shin, leg.boot])];
  const base = layered.map(bone => bone.quaternion.clone()), baseHips = hips.position.clone();
  const angle = new THREE.Quaternion(), desired = new THREE.Quaternion(), parentQ = new THREE.Quaternion();
  const fading = new Map();
  let current = null, state = null, fade = 0, fadeTime = 0, air = 0, turn = 0;

  function restore() {
    hips.position.copy(baseHips);
    layered.forEach((bone, i) => bone.quaternion.copy(base[i]));
  }
  function reset() {
    restore();
    mixer.stopAllAction();
    fading.clear();
    current = state = null;
    air = turn = 0;
    baseHips.copy(hips.position);
    layered.forEach((bone, i) => base[i].copy(bone.quaternion));
  }
  function update(delta, pose) {
    // PropertyMixer can skip constant keys. Remove LAST frame's layers even on a clamped action.
    restore();
    const { speed = 0, crouch = 0, pitch = 0, forward = 1, strafe = 0 } = pose;
    const next = pose.dead ? 'Death' : speed > (state === 'Run' ? 0.12 : 0.25) ? 'Run' : 'Idle';
    const clip = library.clips[next];
    if (next !== state || (next !== 'Death' && current.getClip() !== clip)) {
      const action = mixer.clipAction(clip);
      if (!fading.has(action)) {
        action.reset().setLoop(next === 'Death' ? THREE.LoopOnce : THREE.LoopRepeat, next === 'Death' ? 1 : Infinity);
        action.clampWhenFinished = next === 'Death';
        action.setEffectiveWeight(0).play();
        fading.set(action, 0);
      }
      // Crossfade from actual current weights: reversing direction halfway through a fade cannot pop.
      for (const a of fading.keys()) fading.set(a, a.getEffectiveWeight());
      fadeTime = current ? (next === 'Death' ? 0.12 : 0.20) : 0;
      fade = 0; current = action; state = next;
    }
    if (state === 'Run') current.setEffectiveTimeScale((forward < -0.25 ? -1 : 1) * speed / library.runSpeed);
    fade += delta;
    const t = fadeTime ? THREE.MathUtils.smoothstep(fade / fadeTime, 0, 1) : 1;
    for (const [action, from] of fading) {
      action.setEffectiveWeight(THREE.MathUtils.lerp(from, action === current ? 1 : 0, t));
      if (t === 1 && action !== current) { action.stop(); fading.delete(action); }
    }
    mixer.update(delta);
    baseHips.copy(hips.position);
    layered.forEach((bone, i) => base[i].copy(bone.quaternion));
    if (pose.dead) return;

    const k = 1 - Math.exp(-14 * delta);
    air += ((pose.air ? 1 : 0) - air) * k;
    const sign = forward < -0.25 ? -1 : 1;
    const targetTurn = state === 'Run' ? clamp(Math.atan2(-strafe * sign, Math.abs(forward)), -1.1, 1.1) : 0;
    turn += (targetTurn - turn) * k;
    const drop = crouch * config.crouchDrop, back = 0.14 * crouch;
    hips.position.y -= drop; hips.position.z += back;
    for (const [i, leg] of legs.entries()) {
      if (crouch || air > 0.001) {
        const [a, b] = bendLeg(leg, leg.height - drop - air * (i ? 0.11 : 0.19), leg.depth + back + air * 0.09);
        leg.thigh.rotateX(a); leg.shin.rotateX(b); leg.boot.rotateX(-a - b);
      }
      leg.thigh.quaternion.premultiply(angle.setFromAxisAngle(yAxis, turn));
    }
    spine.rotateX(0.18 * pitch - 0.17 * crouch);
    head.rotateX(0.48 * pitch);
    // Only the dedicated grip pivot compensates for the animated pelvis/chest. The barrel follows
    // the transmitted yaw/pitch even during a strafe, a crouch or a rotated parent bone.
    root.getWorldQuaternion(desired).multiply(angle.setFromAxisAngle(xAxis, pitch));
    aim.quaternion.copy(aim.parent.getWorldQuaternion(parentQ).invert().multiply(desired)).multiply(angle.copy(socket.quaternion).invert());
  }
  return { mixer, update, reset, get state() { return state; }, get action() { return current; },
    dispose() { reset(); mixer.uncacheRoot(root); } };
}
