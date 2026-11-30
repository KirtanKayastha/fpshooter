import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { BufferGeometry, Float32BufferAttribute, Matrix4, Mesh, MeshLambertMaterial, Vector3 } from 'three';

const loader = new GLTFLoader();
const models = new Map();

// Cache the in-flight parse as well as the result. Instances share geometry and textures.
export function loadModel(url) {
  if (!models.has(url)) models.set(url, loader.loadAsync(url).then(gltf => {
    console.info(`[animations] ${url} embedded clips:`, gltf.animations.map(clip => clip.name));
    return gltf;
  }));
  return models.get(url);
}

// Rendering and collision consume the same bytes, origin, and scale.
export async function loadArena(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const bytes = await response.arrayBuffer();
  const { scene } = await loader.parseAsync(bytes, new URL('.', response.url).href);
  return { scene, world: globalThis.MeshWorld.fromGLB(bytes) };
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
