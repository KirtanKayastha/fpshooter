// npm run models:compress [-- <uncompressed GLB directory>]
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import { draco, textureCompress } from '@gltf-transform/functions';
import codec from 'draco3dgltf';
import sharp from 'sharp';
import maps from '../public/js/maps.js';

const output = fileURLToPath(new URL('../public/models/', import.meta.url));
const input = resolve(process.argv[2] || output);
const collisionOnly = new Set(maps.list.filter(m => m.collider !== m.model && m.collider !== m.mobileModel).map(m => m.collider));
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'draco3d.encoder': await codec.createEncoderModule(), 'draco3d.decoder': await codec.createDecoderModule()
});
const packed = json => json.meshes.every(m => m.primitives.every(p => p.extensions?.KHR_draco_mesh_compression)) &&
  (json.images || []).every(image => image.mimeType === 'image/webp');

for (const name of (await readdir(input)).filter(n => n.endsWith('.glb')).sort()) {
  if (collisionOnly.has(`/models/${name}`)) continue;
  const original = await readFile(join(input, name));
  const source = await io.binaryToJSON(original);
  let bytes = original;
  if (!packed(source.json)) {
    const doc = await io.readJSON(source), root = doc.getRoot();
    const pilot = name === 'trooper.glb';
    if (pilot) {
      const nodeAt = name => root.listNodes().find(node => node.getName() === name);
      const nearNode = nodeAt('Trooper'), farNode = nodeAt('Distant');
      const near = nearNode.getMesh().listPrimitives()[0], far = farNode.getMesh().listPrimitives()[0];
      // The source LOD borrows the near vertex stream. Draco renumbers each primitive independently.
      if (far.getAttribute('POSITION') === near.getAttribute('POSITION')) {
        for (const semantic of near.listSemantics()) far.setAttribute(semantic, near.getAttribute(semantic));
        far.setMaterial(near.getMaterial());
        // The alternate scene needs its own joint nodes. In-game actors still swap only geometry.
        const skin = nearNode.getSkin(), scene = root.listScenes().find(s => s.listChildren().includes(farNode));
        const joints = new Map(skin.listJoints().map(j => [j, doc.createNode(`${j.getName()}LOD`).setMatrix(j.getMatrix())]));
        const farSkin = doc.createSkin('Distance rig').setInverseBindMatrices(skin.getInverseBindMatrices()).setSkeleton(joints.get(skin.getSkeleton()));
        for (const [joint, copy] of joints) {
          (joints.get(joint.getParentNode()) || scene).addChild(copy);
          farSkin.addJoint(copy);
        }
        farNode.setSkin(farSkin);
      }
    }
    for (const mesh of root.listMeshes()) {
      if (mesh.getExtras().sourceObjects) mesh.setExtras({ ...mesh.getExtras(),
        sourceLayout: 'sourceObjects vertex/index ranges refer to the original pre-Draco Blender export.' });
    }
    const webp = { encoder: sharp, targetFormat: 'webp', effort: 100, formats: /image\/(png|jpeg)/ };
    await doc.transform(
      // Do not chroma-subsample the independent channels of normal and packed material maps.
      textureCompress({ ...webp, slots: /normalTexture|occlusionTexture|metallicRoughnessTexture/, nearLossless: true, quality: 30 }),
      textureCompress({ ...webp, slots: /emissiveTexture/, lossless: true }),
      textureCompress({ ...webp, quality: 92 }),
      draco({ method: pilot ? 'sequential' : 'edgebreaker', encodeSpeed: 2,
        quantizePosition: pilot ? 18 : 0, quantizeNormal: pilot ? 14 : 0,
        quantizeTexcoord: pilot ? 16 : 0, quantizeGeneric: pilot ? 16 : 0, quantizeColor: 0 })
    );
    bytes = await io.writeBinary(doc);
    if (!packed((await io.binaryToJSON(bytes)).json)) throw new Error(`${name}: incomplete Draco/WebP conversion`);
  }
  if (bytes.length >= 50_000_000) throw new Error(`${name}: exceeds the 50 MB file limit`);
  if (bytes !== original || input !== resolve(output)) await writeFile(join(output, name), bytes);
  console.log(`${name}: ${original.length} -> ${bytes.length} bytes`);
}
