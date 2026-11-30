// Offline: node tools/build-weapon-animation.mjs (uses only the game's pinned Three).
import { readFile, writeFile } from 'node:fs/promises';
import { Box3, Color, Matrix4, MeshStandardMaterial, Object3D, Scene, Uint8BufferAttribute, Vector3 } from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { unzipSync } from 'three/addons/libs/fflate.module.js';

// GLTFExporter's binary path uses just this one browser FileReader operation.
globalThis.FileReader ??= class {
  async readAsArrayBuffer(blob) { this.result = await blob.arrayBuffer(); this.onloadend(); }
};

const names = ['Rifle', 'SniperRifle', 'Shotgun'];
const models = new URL('../public/models/', import.meta.url);
const archive = new URL('../3d/FBX-20261130T065459Z-1-001.zip', import.meta.url);
const files = unzipSync(await readFile(archive), { filter: entry => names.some(n => entry.name === `FBX/${n}.fbx`) });
const kit = (await new GLTFLoader().parseAsync(Uint8Array.from(await readFile(new URL('weapons.glb', models))).buffer, '')).scene;
// Match the named MTL regions and linear vertex colors in tools/convert_weapons.py.
const palette = { LightWood: 0xaf754c, DarkWood: 0x70452e, Black: 0x353c43, Barrels: 0x58636d, Barrel: 0x58636d,
  Metal: 0x78858e, DarkMetal: 0x505b66, Green: 0x71825b, Trigger: 0x747d83, Magazine: 0x465149 };

for (const name of names) {
  const source = `FBX/${name}.fbx`, rig = new FBXLoader().parse(files[source].buffer, '');
  const mesh = rig.children.find(o => o.isSkinnedMesh), geo = mesh.geometry, ref = kit.getObjectByName(name);
  const clips = rig.animations;
  console.log(`${source} source takes: ${JSON.stringify(clips.map(c => c.name))}`);
  for (const c of clips) console.log(`  ${c.name} (${c.duration.toFixed(3)}s): ${c.tracks.map(t => t.name).join(', ')}`);
  rig.traverse(o => { o.userData = {}; });
  rig.updateMatrixWorld(true);

  const pts = Array.from({ length: geo.attributes.position.count }, (_, i) => mesh.localToWorld(mesh.getVertexPosition(i, new Vector3())));
  const bounds = new Box3().setFromPoints(pts), muzzle = new Vector3().fromArray(ref.userData.muzzle);
  const tip = new Box3().setFromPoints(pts.filter(p => p.z < bounds.min.z + 0.001)).getCenter(new Vector3());
  const scale = (ref.geometry.boundingBox.max.z - muzzle.z) / (bounds.max.z - bounds.min.z);
  const fit = new Matrix4().makeScale(scale, scale, scale).setPosition(muzzle.addScaledVector(tip, -scale));
  for (const p of pts) p.applyMatrix4(fit);

  // Keep the FBX skin, normals and weights. Remove only shot FX and the fixed optic:
  // gameplay supplies the tracer, and the same source optic is already equipable from the static kit.
  const scope = kit.getObjectByName('Scope2x').geometry.attributes.position;
  const mount = new Vector3().fromArray(ref.userData.mount);
  const scopePoints = name === 'SniperRifle' ? Array.from({ length: scope.count }, (_, i) => new Vector3().fromBufferAttribute(scope, i).add(mount)) : [];
  const scopeVertex = pts.map(p => scopePoints.some(q => q.distanceToSquared(p) < 1e-11));
  const colors = new Uint8BufferAttribute(pts.length * 4, 4, true), indices = [];
  for (const { start, count, materialIndex } of geo.groups) {
    const region = mesh.material[materialIndex].name;
    if (region.startsWith('Bullet')) continue;
    if (!(region in palette)) throw new Error(`Unmapped ${name} material ${region}`);
    const { r, g, b } = new Color(palette[region]);
    for (let i = start; i < start + count; i += 3) {
      if (scopeVertex[i] && scopeVertex[i + 1] && scopeVertex[i + 2]) continue;
      for (let j = i; j < i + 3; j++) { colors.setXYZW(j, r, g, b, 1); indices.push(j); }
    }
  }
  geo.applyMatrix4(fit.clone().multiply(mesh.bindMatrix));
  geo.setAttribute('color', colors);
  geo.setIndex(indices);
  geo.clearGroups();
  mesh.geometry = mergeVertices(geo, 1e-6);
  const xyz = mesh.geometry.attributes.position, welded = mesh.geometry.index.array, faces = [];
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  for (let i = 0; i < welded.length; i += 3) {
    a.fromBufferAttribute(xyz, welded[i]); b.fromBufferAttribute(xyz, welded[i + 1]); c.fromBufferAttribute(xyz, welded[i + 2]);
    if (b.sub(a).cross(c.sub(a)).lengthSq() > 1e-18) faces.push(welded[i], welded[i + 1], welded[i + 2]);
  }
  mesh.geometry.setIndex(faces);
  mesh.material = new MeshStandardMaterial({ name: 'MattePalette', vertexColors: true, roughness: 0.72, metalness: 0.12 });

  // Bake the fitted mesh in viewmodel bind space; keep every FBX joint and animation key unchanged.
  const scene = new Scene(), inverseFit = fit.clone().invert();
  scene.name = `${name}View`;
  scene.userData = { ...ref.userData, source };
  scene.add(rig, mesh);
  mesh.position.set(0, 0, 0); mesh.quaternion.identity(); mesh.scale.setScalar(1);
  mesh.skeleton.boneInverses.forEach(m => m.multiply(inverseFit));
  mesh.bind(mesh.skeleton, new Matrix4());
  rig.name = `${name}Fit`;
  rig.applyMatrix4(fit);
  const frame = new Object3D();
  frame.name = 'ViewAttachmentFrame';
  scene.add(frame);
  scene.updateMatrixWorld(true);
  rig.getObjectByName('Control').attach(frame); // Identity in fitted space at rest.

  const glb = await new GLTFExporter().parseAsync(scene, { binary: true, animations: clips });
  await writeFile(new URL(`view-${name}.glb`, models), new Uint8Array(glb));
  console.log(`  view-${name}.glb: ${glb.byteLength} bytes, ${faces.length / 3} triangles, 1 skinned draw`);
}
