'use strict';

// Offline only. Install these in a scratch npm prefix, set NODE_PATH to its node_modules,
// then run `node tools/build-trooper.cjs`. Requires bsdtar with 7z support.
// @gltf-transform/core@4.2.1 meshoptimizer@0.24.0 pngjs@7.0.0 jpeg-js@0.4.4
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { Document, NodeIO } = require('@gltf-transform/core');
const { MeshoptSimplifier, MeshoptEncoder } = require('meshoptimizer');
const { PNG } = require('pngjs');
const jpeg = require('jpeg-js');
const { Vector3, Quaternion, Matrix4, MathUtils, BufferGeometry, BufferAttribute } = require('three');

const root = path.resolve(__dirname, '..');
const archive = path.join(root, '3d/sci-fi-soldier-futuristic-combat-trooper.zip');
const inner = 'source/uploads_files_2111979_teci_pilot_obj-1.7z';
const regions = [
  ['TECI_helmet', 'teci_helmet_low_TECI_helmet', 'teci_helmet', ''],
  ['torso', 'tecibody_low_torso', 'tecibody_low_torso', 'torso_all/'],
  ['arm', 'concept_arms_low_arm', 'concept_arms_low_arm', 'arms/'],
  ['pants', 'tecipants_low_pants', 'tecipants_low_pants', 'pants/'],
  ['gear', 'tecibody_low_gear', 'tecibody_low_gear', 'torso_all/'],
  ['jumpjet', 'tecibody_low_jumpjet', 'tecibody_low_jumpjet', 'torso_all/']
];
const glow = new Set(['TECI_helmet', 'torso', 'jumpjet']);
const v = (...args) => new Vector3(...args);
// The OBJ is Y-up, faces +Z, and its boot soles are at -1.0109. The game faces -Z.
const world = (x, y, z) => v(-x * .88, (y + 1.0109) * .88, (.038 - z) * .88);

function tile(file, size) {
  const img = PNG.sync.read(fs.readFileSync(file));
  const rgb = new Uint8Array(size * size * 3);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const x0 = Math.floor(x * img.width / size), x1 = Math.floor((x + 1) * img.width / size);
    const y0 = Math.floor(y * img.height / size), y1 = Math.floor((y + 1) * img.height / size);
    let r = 0, g = 0, b = 0;
    for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) {
      const k = 4 * (i + j * img.width);
      r += img.data[k]; g += img.data[k + 1]; b += img.data[k + 2];
    }
    const n = (x1 - x0) * (y1 - y0), off = 3 * (x + size * y);
    rgb[off] = Math.round(r / n); rgb[off + 1] = Math.round(g / n); rgb[off + 2] = Math.round(b / n);
  }
  return rgb;
}

function atlas(tmp, doc, kind, cell) {
  const width = cell * 3, height = cell * 2, data = Buffer.alloc(width * height * 4, 255);
  const pad = cell / 80, size = cell - 2 * pad;
  regions.forEach(([mat, base, surface, dir], i) => {
    const outer = path.join(tmp, 'textures');
    const source = path.join(tmp, 'source/textures', dir);
    const read = (folder, key, suffix) => tile(path.join(folder, `${key}_${suffix}.png`), size);
    let rgba;
    if (kind === 'Surface') {
      rgba = read(outer, surface, 'AO');
      const rough = read(outer, surface, 'ROUGH'), metal = read(source, surface, 'METAL');
      for (let j = 0; j < rgba.length; j += 3) {
        rgba[j + 1] = rough[j]; rgba[j + 2] = metal[j];
      }
    } else if (kind === 'Lights') {
      rgba = glow.has(mat) ? read(source, base, 'Emissive') : new Uint8Array(size * size * 3);
      for (let j = 0; j < rgba.length; j += 3) {
        const light = Math.max(rgba[j], rgba[j + 1], rgba[j + 2]);
        rgba[j] = rgba[j + 1] = rgba[j + 2] = light;
      }
    } else {
      rgba = read(outer, base, kind);
    }
    for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) {
      const src = 3 * (MathUtils.clamp(x - pad, 0, size - 1) + size * MathUtils.clamp(y - pad, 0, size - 1));
      const dst = 4 * (x + i % 3 * cell + width * (y + Math.floor(i / 3) * cell));
      data[dst] = rgba[src]; data[dst + 1] = rgba[src + 1]; data[dst + 2] = rgba[src + 2];
    }
  });
  const mask = kind === 'Lights';
  const bytes = mask ? PNG.sync.write({ data, width, height }, { colorType: 0 }) : jpeg.encode({ data, width, height }, 86).data;
  return doc.createTexture(kind).setMimeType(mask ? 'image/png' : 'image/jpeg').setImage(bytes);
}

async function convert(tmp) {
  const source = path.join(tmp, 'source');
  execFileSync('tar', ['-xf', archive, '-C', tmp, inner, 'textures/*']);
  const extra = regions.flatMap(([mat, base, surface, dir]) => [
    `textures/${dir}${surface}_METAL.png`, ...(glow.has(mat) ? [`textures/${dir}${base}_Emissive.png`] : [])
  ]);
  execFileSync('tar', ['-xf', path.join(tmp, inner), '-C', source, 'teci_pilot.obj', ...extra]);

  const doc = new Document(), buf = doc.createBuffer(), scene = doc.createScene('TECI pilot');
  doc.getRoot().setDefaultScene(scene);
  const acc = (type, array) => doc.createAccessor().setType(type).setArray(array).setBuffer(buf);
  const joints = [], bones = new Map();
  const skin = doc.createSkin('Pilot field rig');
  function joint(name, pos, parent) {
    const node = doc.createNode(name);
    if (parent) parent.node.addChild(node); else scene.addChild(node);
    node.setTranslation(pos.clone().sub(parent ? parent.pos : v()).toArray());
    const bone = { name, node, pos, i: joints.length };
    joints.push(bone); bones.set(name, bone); skin.addJoint(node);
    return bone;
  }
  const pelvis = joint('Hips', world(0, -.063, -.03));
  const spine = joint('Spine', world(0, .05, -.035), pelvis);
  const head = joint('Helmet', world(0, .575, .014), spine);
  const aim = joint('Aim', world(0, .48, -.035), spine);
  const socket = doc.createNode('RifleSocket').setTranslation(v(.115, 1.265, -.20).sub(aim.pos).toArray());
  aim.node.addChild(socket);
  for (const [s, side] of [[1, 'R'], [-1, 'L']]) {
    const limb = (name, x, y, z, parent) => joint(name + side, world(-s * x, y, z), parent);
    const upper = limb('UpperArm', .19, .48, -.045, aim);
    const fore = limb('Forearm', .39, .259, -.077, upper);
    const hand = limb('Hand', .554, .096, -.060, fore);
    const thigh = limb('Thigh', .116, -.071, -.026, pelvis);
    const shin = limb('Shin', .141, -.475, .001, thigh);
    limb('Boot', .166, -.867, -.044, shin);

    // Two-link arm placement keeps the actual gloves on the grip and fore-end.
    const wrist = s === 1 ? v(.175, 1.226, -.108) : v(.014, 1.253, -.324);
    const target = wrist.clone().sub(upper.pos), direction = target.clone().normalize();
    const len1 = fore.pos.distanceTo(upper.pos), len2 = hand.pos.distanceTo(fore.pos);
    const dist = Math.min(target.length(), len1 + len2 - .0001);
    const along = (len1 * len1 + dist * dist - len2 * len2) / (2 * dist);
    const pole = v(s * .76, -1, .25);
    pole.addScaledVector(direction, -pole.dot(direction)).normalize();
    const elbow = upper.pos.clone().addScaledVector(direction, along).addScaledVector(pole, Math.sqrt(Math.max(0, len1 * len1 - along * along)));
    const rotation = (from, to) => new Quaternion().setFromUnitVectors(from.normalize(), to.normalize());
    const qUpper = rotation(fore.pos.clone().sub(upper.pos), elbow.clone().sub(upper.pos));
    const qFore = rotation(hand.pos.clone().sub(fore.pos), wrist.clone().sub(elbow));
    const fingers = (s === 1 ? v(-.53, .23, -.82) : v(.82, .29, -.49)).normalize();
    const qHand = rotation(v(s * .72, -.69, .09), fingers);
    const palm = v(-s * .69, -.72, 0).normalize().applyQuaternion(qHand);
    const contact = s === 1 ? v(-1, 0, 0) : v(0, 1, 0);
    contact.addScaledVector(fingers, -contact.dot(fingers)).normalize();
    qHand.premultiply(new Quaternion().setFromAxisAngle(fingers, Math.atan2(fingers.dot(palm.clone().cross(contact)), palm.dot(contact))));
    upper.node.setRotation(qUpper.toArray());
    fore.node.setRotation(qUpper.clone().invert().multiply(qFore).toArray());
    hand.node.setRotation(qFore.clone().invert().multiply(qHand).toArray());
  }
  skin.setSkeleton(pelvis.node).setInverseBindMatrices(acc('MAT4', new Float32Array(joints.flatMap(({ pos }) =>
    new Matrix4().makeTranslation(-pos.x, -pos.y, -pos.z).toArray()))));

  function weights(mat, p) {
    const side = p.x > 0 ? 'R' : 'L';
    const bone = name => bones.get(name + side);
    const blend = (a, b, mix) => {
      const w = Math.round(255 * mix);
      if (w === 255) return { j: [b.i, 0, 0, 0], w: [255, 0, 0, 0] };
      return { j: [a.i, w ? b.i : 0, 0, 0], w: [255 - w, w, 0, 0] };
    };
    const smooth = MathUtils.smoothstep;
    if (mat === 'TECI_helmet') return blend(spine, head, smooth(p.y, 1.32, 1.435));
    if (mat === 'arm') {
      const upper = bone('UpperArm'), fore = bone('Forearm'), hand = bone('Hand');
      const t = (Math.abs(p.x) - Math.abs(upper.pos.x)) * .7 + (upper.pos.y - p.y) * .71;
      const elbow = fore.pos.distanceTo(upper.pos), wrist = elbow + hand.pos.distanceTo(fore.pos);
      if (t < .08) return blend(aim, upper, smooth(t, -.06, .08));
      if (t < (elbow + wrist) / 2) return blend(upper, fore, smooth(t, elbow - .045, elbow + .045));
      return blend(fore, hand, smooth(t, wrist - .027, wrist + .027));
    }
    if (mat === 'pants') {
      const thigh = bone('Thigh'), shin = bone('Shin'), boot = bone('Boot');
      if (p.y > thigh.pos.y - .13) return blend(thigh, pelvis, smooth(p.y, thigh.pos.y - .13, thigh.pos.y + .065));
      if (p.y > shin.pos.y - .14) return blend(shin, thigh, smooth(p.y, shin.pos.y - .064, shin.pos.y + .064));
      return blend(boot, shin, smooth(p.y, boot.pos.y - .036, boot.pos.y + .036));
    }
    return blend(pelvis, spine, smooth(p.y, .83, 1.02));
  }

  const verts = [], uvs = [], normals = [], refs = [], indices = [], unique = new Map();
  let region = -1;
  for (const line of fs.readFileSync(path.join(source, 'teci_pilot.obj'), 'utf8').split(/\r?\n/)) {
    const [cmd, ...a] = line.trim().split(/\s+/);
    if (cmd === 'v') verts.push(world(...a.map(Number)));
    else if (cmd === 'vt') uvs.push(a.map(Number));
    else if (cmd === 'vn') normals.push(v(-a[0], +a[1], -a[2]).normalize().toArray());
    else if (cmd === 'usemtl') region = regions.findIndex(row => row[0] === a[0]);
    else if (cmd === 'f') {
      if (region < 0 || a.length !== 3) throw new Error('Unexpected pilot material or non-triangle face');
      for (const ref of a) {
        const key = region + ':' + ref;
        if (!unique.has(key)) {
          const [pi, ti, ni] = ref.split('/').map(i => Number(i) - 1);
          const p = verts[pi].clone(), n = v(...normals[ni]), [u, t] = uvs[ti];
          const material = regions[region][0], influences = weights(material, p);
          if (material === 'arm') {
            // Curl the supplied open gloves around the stock in the bind mesh, without fifty finger bones.
            const s = p.x > 0 ? 1 : -1, wrist = bones.get(s > 0 ? 'HandR' : 'HandL').pos;
            const fingers = v(s * .72, -.69, .09).normalize(), palm = v(-s * .69, -.72, 0).normalize();
            const length = p.clone().sub(wrist).dot(fingers) - .083;
            if (length > 0) {
              const angle = Math.min(1.9, length / .064);
              p.addScaledVector(fingers, .064 * Math.sin(angle) - length).addScaledVector(palm, .064 * (1 - Math.cos(angle)));
              n.applyAxisAngle(fingers.cross(palm).normalize(), angle);
            }
          }
          const inset = .0125, tex = [(region % 3 + inset + u * (1 - 2 * inset)) / 3,
            (Math.floor(region / 3) + inset + (1 - t) * (1 - 2 * inset)) / 2];
          unique.set(key, refs.length);
          refs.push({ p: p.toArray(), n: n.toArray(), uv: tex, region, ...influences });
        }
        indices.push(unique.get(key));
      }
    }
  }
  await Promise.all([MeshoptSimplifier.ready, MeshoptEncoder.ready]);
  // Retain the tiny helmet antenna stalk together with its cap in the close-up tier.
  const lock = Uint8Array.from(refs, ({ p: [x, y, z] }) => y > 1.55 && x < -.078 && x > -.112 && z > .003 && z < .035);
  const [idx] = MeshoptSimplifier.simplifyWithAttributes(new Uint32Array(indices), new Float32Array(refs.flatMap(x => x.p)), 3,
    new Float32Array(refs.flatMap(x => [...x.uv, ...x.n])), 5, [1, 1, .05, .05, .05], lock, 9000 * 3, .015, ['Prune']);
  const [remap, count] = MeshoptEncoder.reorderMesh(idx, true, true);
  const used = new Array(count);
  for (let i = 0; i < remap.length; i++) if (remap[i] !== 0xffffffff) used[remap[i]] = refs[i];

  const surface = atlas(tmp, doc, 'Surface', 160);
  const mat = doc.createMaterial('Pilot armor').setBaseColorTexture(atlas(tmp, doc, 'BaseColor', 320))
    .setNormalTexture(atlas(tmp, doc, 'Normal', 320)).setNormalScale(.82)
    .setMetallicRoughnessTexture(surface).setMetallicFactor(.55).setRoughnessFactor(1)
    .setOcclusionTexture(surface).setOcclusionStrength(.7)
    .setEmissiveTexture(atlas(tmp, doc, 'Lights', 160)).setEmissiveFactor([.22, .7, 1]);
  const values = (key, ArrayType = Float32Array) => new ArrayType(used.flatMap(o => o[key]));
  const positions = values('p'), normalValues = values('n'), texCoords = values('uv');
  const g = new BufferGeometry().setIndex(new BufferAttribute(new Uint16Array(idx), 1));
  g.setAttribute('position', new BufferAttribute(positions, 3)).setAttribute('normal', new BufferAttribute(normalValues, 3))
    .setAttribute('uv', new BufferAttribute(texCoords, 2));
  g.computeTangents();
  const tangents = g.getAttribute('tangent');
  // A few tiny source faces have constant UVs. Give them a valid orthogonal tangent too.
  for (let i = 0; i < count; i++) {
    if (tangents.getX(i) || tangents.getY(i) || tangents.getZ(i)) continue;
    const n = v(...used[i].n), t = (Math.abs(n.y) < .8 ? v(0, 1, 0) : v(1, 0, 0)).cross(n).normalize();
    tangents.setXYZW(i, t.x, t.y, t.z, 1);
  }
  const prim = doc.createPrimitive().setMaterial(mat).setIndices(acc('SCALAR', new Uint16Array(idx)))
    .setAttribute('POSITION', acc('VEC3', positions)).setAttribute('NORMAL', acc('VEC3', normalValues))
    .setAttribute('TANGENT', acc('VEC4', tangents.array))
    .setAttribute('TEXCOORD_0', acc('VEC2', Uint16Array.from(texCoords, n => Math.round(65535 * n))).setNormalized(true))
    .setAttribute('JOINTS_0', acc('VEC4', values('j', Uint8Array)))
    .setAttribute('WEIGHTS_0', acc('VEC4', values('w', Uint8Array)).setNormalized(true));
  scene.addChild(doc.createNode('Trooper').setMesh(doc.createMesh('TECI pilot armor').addPrimitive(prim)).setSkin(skin));
  // Simplify the posed silhouette, with a separate budget for each original material so gear cannot consume the helmet's budget.
  const transforms = joints.map(({ node, pos }) => new Matrix4().fromArray(node.getWorldMatrix())
    .multiply(new Matrix4().makeTranslation(-pos.x, -pos.y, -pos.z)));
  const stance = new Float32Array(used.flatMap(({ p, j, w }) => {
    const point = v();
    for (let k = 0; k < 2; k++) if (w[k]) point.addScaledVector(v(...p).applyMatrix4(transforms[j[k]]), w[k] / 255);
    return point.toArray();
  }));
  const shape = new Float32Array(used.flatMap(o => [...o.uv, ...o.n, ...o.p]));
  const budgets = [370, 180, 445, 450, 455, 110], groups = regions.map(() => []);
  for (let i = 0; i < idx.length; i += 3) groups[used[idx[i]].region].push(idx[i], idx[i + 1], idx[i + 2]);
  const far = groups.flatMap((faces, i) => Array.from(MeshoptSimplifier.simplifyWithAttributes(new Uint32Array(faces), stance, 3,
    shape, 8, [1.2, 1.2, .3, .3, .3, .05, .05, .05], null, budgets[i] * 3, .065, ['Prune', 'ErrorAbsolute'])[0]));
  // Only the index stream differs. A separate non-default scene keeps it out of ordinary GLB renders.
  const distance = doc.createPrimitive().setIndices(acc('SCALAR', new Uint16Array(far))).setAttribute('POSITION', prim.getAttribute('POSITION'));
  doc.createScene('Distance indices').addChild(doc.createNode('Distant').setMesh(doc.createMesh('Distance tier').addPrimitive(distance)));
  const ys = stance.filter((_, i) => i % 3 === 1), sole = Math.min(...ys), sourceHeight = Math.max(...ys) - sole;
  const height = 1.8, scale = height / sourceHeight;
  for (let i = 0; i < positions.length; i++) positions[i] = (positions[i] - (i % 3 === 1 ? sole : 0)) * scale;
  for (const { node } of joints) node.setTranslation(node.getTranslation().map((n, i) => (n - (node === pelvis.node && i === 1 ? sole : 0)) * scale));
  skin.getInverseBindMatrices().setArray(new Float32Array(joints.flatMap(({ pos }) =>
    new Matrix4().makeTranslation(-pos.x * scale, -(pos.y - sole) * scale, -pos.z * scale).toArray())));
  // Preserve the authored grip frame, including the first-person sleeves baked relative to this socket.
  socket.setTranslation(socket.getTranslation().map(n => n * scale)).setScale([scale, scale, scale]);
  scene.setExtras({ source: 'teci_pilot.obj', sourceClips: [], originalTriangles: indices.length / 3, standingHeight: height });
  const output = path.join(root, 'public/models/trooper.glb');
  fs.mkdirSync(path.dirname(output), { recursive: true });
  await new NodeIO().write(output, doc);
  console.log(`Nested OBJ clips: []; embedded GLB clips: ${JSON.stringify(doc.getRoot().listAnimations().map(a => a.getName()))}; standing height ${sourceHeight.toFixed(6)} -> ${height.toFixed(6)} m`);
  console.log(`${verts.length} OBJ positions, ${indices.length / 3} triangles -> ${count} vertices, ${idx.length / 3} near / ${far.length / 3} far triangles, ${joints.length} joints, one draw/actor, ${fs.statSync(output).size} bytes`);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'teci-pilot-'));
convert(tmp).catch(err => { console.error(err); process.exitCode = 1; }).finally(() => fs.rmSync(tmp, { recursive: true, force: true }));
