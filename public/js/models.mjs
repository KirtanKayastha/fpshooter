import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { BufferGeometry, Float32BufferAttribute, Matrix4, Mesh, MeshLambertMaterial, Vector3 } from 'three';

const draco = new DRACOLoader().setDecoderPath('/vendor/three-0.165.0/addons/libs/draco/gltf/');
const loader = new GLTFLoader().setDRACOLoader(draco);
const models = new Map();

// Cache the in-flight parse as well as the result. Instances share geometry and textures.
export function loadModel(url) {
  if (!models.has(url)) models.set(url, loader.loadAsync(url).then(gltf => {
    console.info(`[animations] ${url} embedded clips:`, gltf.animations.map(clip => clip.name));
    return gltf;
  }));
  return models.get(url);
}

// Maps have a shorter lifetime than player/weapon templates. Never put them in the shared model cache.
export function disposeScene(root) {
  const geometries = new Set(), materials = new Set(), textures = new Set(), images = new Set();
  root.removeFromParent();
  root.traverse(o => {
    if (o.isInstancedMesh) o.dispose();
    if (o.isMesh) geometries.add(o.geometry);
    for (const mat of [].concat(o.material || [])) materials.add(mat);
  });
  for (const mat of materials) {
    for (const value of Object.values(mat)) if (value?.isTexture) textures.add(value);
    mat.dispose();
  }
  for (const t of textures) { images.add(t.source.data); t.dispose(); }
  for (const image of images) image?.close?.();
  for (const g of geometries) g.dispose();
}

export const mapVisual = (map, quality) => quality === 'low' && map.mobileModel ? map.mobileModel : map.model;

export async function loadMap(map, quality, signal, progress, existingWorld = null) {
  const url = mapVisual(map, quality), separate = !existingWorld && url !== map.collider;
  // The visual usually accounts for almost all transfer time; reserve the final portion for collision.
  async function read(path, label, start, end) {
    progress(start, label);
    const response = await fetch(path, { signal });
    if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
    const length = Number(response.headers.get('Content-Length'));
    let buffer;
    if (length && response.body && !response.headers.get('Content-Encoding')) {
      const reader = response.body.getReader(), bytes = new Uint8Array(length);
      let received = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        bytes.set(value, received); received += value.length;
        progress(start + (end - start) * 0.9 * received / length, label);
      }
      if (received !== length) throw new Error(`Incomplete download: ${path}`);
      buffer = bytes.buffer;
    } else {
      progress(null, label);
      buffer = await response.arrayBuffer();
    }
    progress(start + (end - start) * 0.9, `Decoding ${label.toLowerCase()}`);
    const { scene } = await loader.parseAsync(buffer, new URL('.', response.url).href);
    if (signal.aborted) { disposeScene(scene); signal.throwIfAborted(); }
    return scene;
  }
  const scene = await read(url, map.name, 2, separate ? 84 : 94);
  let collider;
  try {
    if (separate) collider = await read(map.collider, 'Collision mesh', 84, 94);
    const world = existingWorld || globalThis.MeshWorld.fromScene(collider || scene);
    world.spawnPoints = map.spawns;
    if (map.spawns.length && !existingWorld) globalThis.Arena.spawnPoints(world);
    progress(96, 'Preparing the map');
    return { map, scene, world, url };
  } catch (err) { disposeScene(scene); throw err; }
  finally { if (collider) disposeScene(collider); }
}

// Bake the pilot's already-posed sleeves and gloves once. No second animated skeleton in first person.
export function makeViewArms(template) {
  const pilot = template.getObjectByName('Trooper'), socket = template.getObjectByName('RifleSocket');
  template.updateMatrixWorld(true);
  const toGrip = new Matrix4().copy(socket.matrixWorld).invert().multiply(pilot.matrixWorld);
  const { index, attributes } = pilot.geometry;
  const arm = pilot.skeleton.bones.map(b => /^(Hand|Forearm|UpperArm)[RL]$/.test(b.name));
  const remap = new Map(), positions = [], uv = [], faces = [], point = new Vector3();
  function vertex(i) {
    if (remap.has(i)) return remap.get(i);
    const next = positions.length / 3;
    remap.set(i, next);
    pilot.getVertexPosition(i, point).applyMatrix4(toGrip);
    positions.push(point.x, point.y, point.z);
    uv.push(attributes.uv.getX(i), attributes.uv.getY(i));
    return next;
  }
  for (let i = 0; i < index.count; i += 3) {
    const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
    if (arm[attributes.skinIndex.getX(a)] && arm[attributes.skinIndex.getX(b)] && arm[attributes.skinIndex.getX(c)]) {
      faces.push(vertex(a), vertex(b), vertex(c));
    }
  }
  const shape = new BufferGeometry();
  shape.setIndex(faces);
  shape.setAttribute('position', new Float32BufferAttribute(positions, 3));
  shape.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  shape.computeVertexNormals();
  const arms = new Mesh(shape, new MeshLambertMaterial({ map: pilot.material.map }));
  arms.name = 'ViewArms';
  return arms;
}
