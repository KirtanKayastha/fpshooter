import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import draco3dgltf from 'draco3dgltf';
import { BufferAttribute, BufferGeometry, Texture } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const componentTypes = {
  Int8Array: [Int8Array, 'DT_INT8'], Uint8Array: [Uint8Array, 'DT_UINT8'],
  Int16Array: [Int16Array, 'DT_INT16'], Uint16Array: [Uint16Array, 'DT_UINT16'],
  Uint32Array: [Uint32Array, 'DT_UINT32'], Float32Array: [Float32Array, 'DT_FLOAT32']
};

function decodeMesh(draco, buffer, ids, types) {
  const decoder = new draco.Decoder(), mesh = new draco.Mesh();
  function readArray(Type, count, fill) {
    const length = count * Type.BYTES_PER_ELEMENT, ptr = draco._malloc(length);
    try {
      if (!fill(length, ptr)) throw new Error('Could not read decoded Draco mesh data');
      return new Type(draco.HEAPU8.buffer, ptr, count).slice();
    } finally {
      draco._free(ptr);
    }
  }
  try {
    const status = decoder.DecodeArrayToMesh(new Int8Array(buffer), buffer.byteLength, mesh);
    if (!status.ok()) throw new Error(`Invalid Draco mesh: ${status.error_msg()}`);
    const geometry = new BufferGeometry();
    for (const [name, id] of Object.entries(ids)) {
      const attr = decoder.GetAttributeByUniqueId(mesh, id);
      if (!attr.ptr) throw new Error(`Missing Draco attribute ${name} (id ${id})`);
      const [Type, dataType] = componentTypes[types[name]], size = attr.num_components();
      const values = readArray(Type, mesh.num_points() * size, (length, ptr) =>
        decoder.GetAttributeDataArrayForAllPoints(mesh, attr, draco[dataType], length, ptr));
      geometry.setAttribute(name, new BufferAttribute(values, size));
    }
    const indices = readArray(Uint32Array, mesh.num_faces() * 3, (length, ptr) =>
      decoder.GetTrianglesUInt32Array(mesh, length, ptr));
    return geometry.setIndex(new BufferAttribute(indices, 1));
  } finally {
    draco.destroy(mesh);
    draco.destroy(decoder);
  }
}

let decoderModule;
const loader = new GLTFLoader().setDRACOLoader({
  preload() { return decoderModule ??= draco3dgltf.createDecoderModule({}); },
  decodeDracoFile(buffer, onLoad, ids, types, _colorSpace, onError) {
    return this.preload().then(draco => decodeMesh(draco, buffer, ids, types)).then(onLoad).catch(onError);
  }
});

async function readBytes(url) {
  if (url.protocol === 'file:') {
    const bytes = await readFile(url);
    return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return response.arrayBuffer();
}

loader.register(parser => ({
  // Replace Three's DOM WebP capability probe. Keep the encoded images for tools;
  // GLTFLoader still applies the real material bindings, samplers and color spaces.
  name: 'EXT_texture_webp',
  loadTexture(index) {
    const def = parser.json.textures[index];
    const source = def.extensions?.EXT_texture_webp?.source ?? def.source;
    if (!parser.sourceCache[source]) {
      const image = parser.json.images[source];
      const data = image.bufferView === undefined ? readBytes(new URL(image.uri, parser.options.path)) :
        parser.getDependency('bufferView', image.bufferView);
      parser.sourceCache[source] = data.then(bytes => {
        const texture = new Texture(new Blob([bytes], { type: image.mimeType }));
        Object.assign(texture.userData, image.extras, { mimeType: image.mimeType });
        return texture;
      });
    }
    return parser.loadTextureImage(index, source);
  }
}));

// Shipped GLBs are self-contained. Accept local paths, file URLs, or the served URL.
export async function loadModelFile(pathOrURL) {
  const url = pathOrURL instanceof URL ? pathOrURL : /^(https?:|file:)/i.test(pathOrURL) ?
    new URL(pathOrURL) : pathToFileURL(pathOrURL);
  return loader.parseAsync(await readBytes(url), new URL('.', url).href);
}
