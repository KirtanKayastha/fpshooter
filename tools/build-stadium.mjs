// node tools/build-stadium.mjs [--audit]
// Source-specific offline conversion. The licensed original is never written or served.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { GLB_BUFFER, Logger, NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, EXTTextureWebP } from '@gltf-transform/extensions';
import { compressTexture, dedup, draco, joinPrimitives, palette, prune } from '@gltf-transform/functions';
import codec from 'draco3dgltf';
import { MeshoptSimplifier as opt } from 'meshoptimizer';
import sharp from 'sharp';

const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const source = await readFile(new URL('../3d/modern_stadium.glb', import.meta.url));
const sourceHash = hash(source);
assert.equal(sourceHash, '7b2ed6ebb9f58055c07f0fd8283cbbd305acecba3eb63fe4633c74aaee117690', 'Unknown source layout');
const jsonSize = source.readUInt32LE(12), binOffset = 28 + jsonSize;
const gltf = JSON.parse(source.subarray(20, 20 + jsonSize));
const bin = source.subarray(binOffset);
const bufferView = i => { const v = gltf.bufferViews[i]; return bin.subarray(v.byteOffset || 0, (v.byteOffset || 0) + v.byteLength); };
const world = (p, i) => [p[i * 3] * .0254 - 30.6, p[i * 3 + 2] * .0254 + 1.5, 52.4 - p[i * 3 + 1] * .0254];
const imageName = im => gltf.bufferViews[im.bufferView].name;
const sum = (a, fn) => a.reduce((n, x) => n + fn(x), 0);

function accessor(i) {
  const a = gltf.accessors[i], v = gltf.bufferViews[a.bufferView];
  const n = { VEC3: 3, VEC2: 2, SCALAR: 1 }[a.type], T = { 5126: Float32Array, 5125: Uint32Array }[a.componentType];
  assert(!v.byteStride || v.byteStride === n * T.BYTES_PER_ELEMENT);
  return new T(bin.buffer, bin.byteOffset + (v.byteOffset || 0) + (a.byteOffset || 0), n * a.count);
}

async function audit(bytes) {
  const jl = bytes.readUInt32LE(12), g = JSON.parse(bytes.subarray(20, 20 + jl)), off = jl + 28;
  const prims = g.meshes.flatMap(m => m.primitives), faces = prims.filter(p => (p.mode ?? 4) === 4);
  const images = await Promise.all((g.images || []).map(async (im, id) => {
    const v = g.bufferViews[im.bufferView], start = off + (v.byteOffset || 0), data = bytes.subarray(start, start + v.byteLength);
    const { format, width, height } = await sharp(data).metadata();
    return { id, name: im.name || v.name, format, width, height, bytes: data.length, sha256: hash(data) };
  }));
  const dracoViews = new Set(faces.map(p => p.extensions?.KHR_draco_mesh_compression?.bufferView).filter(v => v !== undefined));
  return { bytes: bytes.length, sha256: hash(bytes), jsonBytes: jl, binBytes: bytes.readUInt32LE(jl + 20),
    geometryBytes: dracoViews.size ? sum([...dracoViews], i => g.bufferViews[i].byteLength) : sum(g.bufferViews.filter(v => v.target), v => v.byteLength),
    imageBytes: sum(images, i => i.bytes), scenes: g.scenes.length, nodes: g.nodes.length, meshes: g.meshes.length,
    primitives: prims.length, materials: g.materials.length, triangles: sum(faces, p => g.accessors[p.indices].count / 3),
    vertices: sum(faces, p => g.accessors[p.attributes.POSITION].count), lines: sum(prims.filter(p => p.mode === 1), p => g.accessors[p.indices].count / 2),
    dracoPrimitives: faces.filter(p => p.extensions?.KHR_draco_mesh_compression).length, images };
}

if (process.argv[2] === '--audit') {
  const report = { provenance: gltf.asset, source: await audit(source),
    sourceLayout: gltf.bufferViews.map(v => ({ offset: v.byteOffset || 0, bytes: v.byteLength, name: v.name })),
    sourceGroups: gltf.materials.map((m, i) => {
      const meshes=gltf.meshes.flatMap((s,n)=>s.primitives[0].material===i?[n]:[]), ps=meshes.map(n=>gltf.meshes[n].primitives[0]);
      const at=ps.map(p=>gltf.accessors[p.attributes.POSITION]), lo=[0,1,2].map(k=>Math.min(...at.map(a=>a.min[k]))), hi=[0,1,2].map(k=>Math.max(...at.map(a=>a.max[k])));
      return { material:i, name:m.name, meshes, triangles:sum(ps.filter(p=>(p.mode??4)===4),p=>gltf.accessors[p.indices].count/3),
        worldMin:world([lo[0],hi[1],lo[2]],0), worldMax:world([hi[0],lo[1],hi[2]],0) };
    }) };
  for (const name of ['stadium', 'stadium-mobile']) {
    try { report[name]=await audit(await readFile(new URL(`../public/models/${name}.glb`, import.meta.url))); }
    catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  console.log(JSON.stringify(report,null,2));
  process.exit(0);
}
assert.equal(process.argv.length, 2, 'Use no arguments to build, or --audit to inspect');

const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({ 'draco3d.encoder': await codec.createEncoderModule() });
await opt.ready;
const linear = n => { n /= 255; return n <= .04045 ? n / 12.92 : ((n + .055) / 1.055) ** 2.4; };
const constants = await Promise.all(gltf.images.map(async im => {
  const s = sharp(bufferView(im.bufferView)).toColourspace('srgb').ensureAlpha();
  const { data, info } = await s.raw().toBuffer({ resolveWithObject: true });
  for (let j = info.channels; j < data.length; j++) if (data[j] !== data[j % info.channels]) return null;
  return [...data.subarray(0, 4)];
}));

// The exporter split 32,968 copies of the same 8-face chair into arbitrary material chunks.
// Each chair has exactly one upper edge (and its reverse). Recover its real transform from
// that edge, not from the chunk/face order. Adjacent chairs are batched only along straight,
// equally spaced authored rows: keep the two physical planes and bake the gaps/bevels in UV.
function seatingRows() {
  const rows = new Map(), seen = new Set();
  for (const m of gltf.meshes) {
    const p = m.primitives[0]; if (p.material !== 17) continue;
    const pos = accessor(p.attributes.POSITION), idx = accessor(p.indices);
    for (let j = 0; j < idx.length; j += 3) {
      const vs = [world(pos, idx[j]), world(pos, idx[j + 1]), world(pos, idx[j + 2])].sort((a, b) => b[1] - a[1]);
      const [a, b, c] = vs, h = a[1] - c[1];
      if (Math.abs(a[1] - b[1]) > .001 || Math.abs(h - .358) > .002) continue;
      const w = Math.hypot(a[0] - b[0], a[2] - b[2]); if (Math.abs(w - .39) > .002) continue;
      const x = (a[0] + b[0]) / 2, z = (a[2] + b[2]) / 2;
      const id = [x, a[1], z].map(t => Math.round(t * 1000)).join(','); if (seen.has(id)) continue;
      seen.add(id);
      let dx = (b[0] - a[0]) / w, dz = (b[2] - a[2]) / w;
      if ((c[0] - x) * (-dz) + (c[2] - z) * dx < 0) { dx = -dx; dz = -dz; }
      const depth = (c[0] - x) * -dz + (c[2] - z) * dx;
      const key = [Math.round(dx * 1000), Math.round(dz * 1000), Math.round(a[1] * 100), Math.round((-x * dz + z * dx) * 100)].join(',');
      if (!rows.has(key)) rows.set(key, []);
      rows.get(key).push({ x, y: a[1], z, dx, dz, h, depth, w, t: x * dx + z * dz });
    }
  }
  assert.equal(seen.size, 32968, 'Unrecognized chair layout');
  return [...rows.values()].map(row => row.sort((a, b) => a.t - b.t));
}

const chairs = seatingRows();
const sector = (x, z) => Math.abs(z) - 19.5 > Math.abs(x) ? (z > 0 ? 'South' : 'North') : (x > 0 ? 'East' : 'West');
const sourceCounts = gltf.materials.map((_, i) => sum(gltf.meshes.filter(m => m.primitives[0].material === i), m => gltf.accessors[m.primitives[0].indices].count / 3));
// Second-pass caps for CAD groups with intentionally disconnected or non-manifold joints.
// For field props the ordinary, topology-preserving pass is sufficient.
const caps = { 0:[10000,4200], 1:[24000,12500], 2:[23000,6500], 6:[4500,1500], 10:[23500,7500], 13:[21000,10500],
  14:[9500,5000], 15:[4600,1600], 18:[3500,1500], 23:[4500,2000], 31:[2800,1100], 34:[8500,3400], 35:[8500,3600],
  38:[1800,600], 39:[9000,3000], 54:[4700,2000], 59:[4500,1800], 60:[8500,3500] };

// Remove whole subpixel fittings, not random triangles/holes in a connected tread or wall.
function withoutFittings(pos, indices, mi, mobile) {
  const n = pos.length / 3, parent = Uint32Array.from({length:n}, (_,i) => i);
  const find = i => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  for (let i=0;i<indices.length;i+=3) {
    const a=find(indices[i]), b=find(indices[i+1]), c=find(indices[i+2]); parent[a]=b; parent[c]=b;
  }
  const lo = new Float32Array(pos.length).fill(Infinity), hi = new Float32Array(pos.length).fill(-Infinity);
  for (let i=0;i<n;i++) {
    const j=3*(parent[i]=find(i));
    for (let k=0;k<3;k++) { lo[j+k]=Math.min(lo[j+k],pos[3*i+k]); hi[j+k]=Math.max(hi[j+k],pos[3*i+k]); }
  }
  let count=0;
  for (let i=0;i<indices.length;i+=3) {
    const j=3*parent[indices[i]], size=Math.max(hi[j]-lo[j],hi[j+1]-lo[j+1],hi[j+2]-lo[j+2]);
    let min=mobile ? .50 : .24;
    if (mi===18) min=!mobile && lo[j+1]<4.1 && Math.abs(lo[j])<48 && Math.abs(lo[j+2])<68 ? .56 : 1.05;
    if (mi===39 || mi===38) min=mobile ? .76 : .48;
    if (mi===14 || mi===15) min=.15; // gold stair edges
    if (mi===10 && mobile && lo[j+1]>25 && size<3.95) min=3.95; // fine upper canopy lattice
    if (size < min) continue;
    indices[count++]=indices[i]; indices[count++]=indices[i+1]; indices[count++]=indices[i+2];
  }
  return indices.subarray(0,count);
}

// The tiled concrete and leather use almost a separate UV island per CAD polygon. Their
// isotropic grain can be mapped metrically on the reduced surface instead. Never reproject
// the actual pitch, lines, scoreboards, nets, banners or other designed graphics.
function projectGrain(pp, indices, scale) {
  const pos=[], uv=[], idx=[], map=new Map();
  for (let i=0;i<indices.length;i+=3) {
    const a=indices[i]*3,b=indices[i+1]*3,c=indices[i+2]*3;
    const ux=pp[b]-pp[a],uy=pp[b+1]-pp[a+1],uz=pp[b+2]-pp[a+2],vx=pp[c]-pp[a],vy=pp[c+1]-pp[a+1],vz=pp[c+2]-pp[a+2];
    const nx=Math.abs(uy*vz-uz*vy),ny=Math.abs(uz*vx-ux*vz),nz=Math.abs(ux*vy-uy*vx), axis=nx>ny && nx>nz ? 0 : ny>nz ? 1 : 2;
    for (let k=0;k<3;k++) {
      const j=indices[i+k],key=j*3+axis;
      if (!map.has(key)) { map.set(key,pos.length/3); pos.push(pp[j*3],pp[j*3+1],pp[j*3+2]); uv.push(pp[j*3+(axis===0?2:0)]*scale, -pp[j*3+(axis===1?2:1)]*scale); }
      idx.push(map.get(key));
    }
  }
  return [pos,uv,idx];
}

// Paint is tessellated *into* the grass in the original. At a player's grazing angle its
// 12 cm triangles drop in and out of pixel coverage on a non-MSAA phone. Bake their exact
// outline to a filtered decal, and extrapolate adjacent real grass into the narrow cutouts.
async function pitchPaint(doc, materials, emit, mobile) {
  const surfaces = [], batches = new Map(), size = mobile ? 1024 : 2048, ss = size * 4;
  const cover = Buffer.alloc(ss * ss), screen = v => [(v[0]+40)*ss/80,(v[2]+56)*ss/112];
  for (const [mesh, mi] of [[175,45],[179,49],[178,48]]) {
    const prim=gltf.meshes[mesh].primitives[0], pts=accessor(prim.attributes.POSITION), tex=accessor(prim.attributes.TEXCOORD_0), ix=accessor(prim.indices);
    for (let i=0;i<ix.length;i+=3) {
      const ids=[ix[i],ix[i+1],ix[i+2]], vs=ids.map(id=>world(pts,id)), [a,b,c]=vs;
      const det=(b[0]-a[0])*(c[2]-a[2])-(b[2]-a[2])*(c[0]-a[0]); if (Math.abs(det)<1e-7) continue;
      if (mi!==48) { surfaces.push({mi,vs,det,uv:ids.map(id=>[tex[id*2],tex[id*2+1]])}); continue; }
      const x=(a[0]+b[0]+c[0])/3, z=(a[2]+b[2]+c[2])/3;
      let best, distance=Infinity;
      for (const s of surfaces) for (let e=0;e<3;e++) {
        const p=s.vs[e],q=s.vs[(e+1)%3],dx=q[0]-p[0],dz=q[2]-p[2];
        const t=Math.max(0,Math.min(1,((x-p[0])*dx+(z-p[2])*dz)/(dx*dx+dz*dz)));
        const d=(x-p[0]-t*dx)**2+(z-p[2]-t*dz)**2; if (d<distance) {distance=d;best=s;}
      }
      if (!batches.has(best.mi)) batches.set(best.mi,{pos:[],uv:[],idx:[]});
      const batch=batches.get(best.mi),[o,p,q]=best.vs,[u,v,w]=best.uv;
      for (const [x,,z] of vs) {
        const f=((x-o[0])*(q[2]-o[2])-(z-o[2])*(q[0]-o[0]))/best.det;
        const g=((p[0]-o[0])*(z-o[2])-(p[2]-o[2])*(x-o[0]))/best.det;
        batch.idx.push(batch.pos.length/3); batch.pos.push(x,0,z);
        batch.uv.push(u[0]+f*(v[0]-u[0])+g*(w[0]-u[0]),u[1]+f*(v[1]-u[1])+g*(w[1]-u[1]));
      }
      const pix=vs.map(screen), ys=pix.map(v=>v[1]);
      for (let y=Math.ceil(Math.min(...ys)-.5);y<Math.max(...ys)-.5;y++) {
        const hits=[];
        for (let e=0;e<3;e++) {
          const [a,b]=pix[e],[c,d]=pix[(e+1)%3];
          if ((b<=y+.5)!==(d<=y+.5)) hits.push(a+(c-a)*(y+.5-b)/(d-b));
        }
        if (hits.length===2) cover.fill(255,y*ss+Math.ceil(Math.min(...hits)-.5),y*ss+Math.ceil(Math.max(...hits)-.5));
      }
    }
  }
  for (const [mi,b] of batches) emit('Pitch', materials[mi], b.pos,b.uv,b.idx);
  const alpha=await sharp(cover,{raw:{width:ss,height:ss,channels:1}}).resize(size,size).greyscale().raw().toBuffer();
  const rgb=await sharp(materials[48].getBaseColorTexture().getImage()).resize(1,1).toColourspace('srgb').raw().toBuffer();
  const rgba=Buffer.alloc(size*size*4);
  // WebP and some browser decoders clear RGB under zero alpha. That turns white paint
  // black in the lower mips, effectively squaring coverage and erasing the distant lines.
  for (let i=0;i<alpha.length;i++) {rgba[i*4]=rgb[0];rgba[i*4+1]=rgb[1];rgba[i*4+2]=rgb[2];rgba[i*4+3]=Math.max(1,alpha[i]);}
  const tex=doc.createTexture('AuthoredPitchPaint').setMimeType('image/webp').setImage(await sharp(rgba,{raw:{width:size,height:size,channels:4}}).webp({lossless:true}).toBuffer());
  const paint=doc.createMaterial('Field paint').setMetallicFactor(0).setRoughnessFactor(.6).setAlphaMode('BLEND').setBaseColorTexture(tex);
  emit('PitchMarkings',paint,[-40,.012,-56,-40,.012,56,40,.012,-56,40,.012,56],[0,0,0,1,1,0,1,1],[0,1,2,2,1,3]);
}

async function build(mobile) {
  // Read only materials and embedded maps into Transform. Decode the 358 MB CAD geometry a
  // primitive at a time instead of constructing two full intermediate high-poly documents.
  const doc = await io.readJSON({ json: { ...gltf, nodes: [], meshes: [], accessors: [], scenes: [{ name: 'Modern Stadium' }], scene: 0 }, resources: { [GLB_BUFFER]: bin } });
  doc.setLogger(new Logger(Logger.Verbosity.WARN));
  const root = doc.getRoot(), scene = root.listScenes()[0], stadium = doc.createNode('Stadium'); scene.addChild(stadium);
  const materials = root.listMaterials(), textures = root.listTextures(), buffer = root.listBuffers()[0];
  const extras = root.getAsset().extras;
  root.getAsset().extras = { ...extras, sourceSha256: sourceHash, lod: mobile ? 'mobile' : 'desktop',
    rawInchesToWorldMetres: ['0.0254*x-30.6', '0.0254*z+1.5', '52.4-0.0254*y'], pitchMetres: [68.3, 105.6] };
  const zones = new Map();
  function emit(name, material, pos, uv, index) {
    if (!index.length) return;
    if (!zones.has(name)) { const m = doc.createMesh(name); zones.set(name, m); stadium.addChild(doc.createNode(name).setMesh(m)); }
    const att = (type, arr) => doc.createAccessor('', buffer).setType(type).setArray(arr);
    const prim = doc.createPrimitive().setMaterial(material).setAttribute('POSITION', att('VEC3', Float32Array.from(pos)))
      .setIndices(att('SCALAR', pos.length / 3 > 65534 ? Uint32Array.from(index) : Uint16Array.from(index)));
    if (uv) prim.setAttribute('TEXCOORD_0', att('VEC2', Float32Array.from(uv)));
    zones.get(name).addPrimitive(prim);
  }
  for (let i = 0; i < textures.length; i++) textures[i].setName(imageName(gltf.images[i]).replace(/\.[^.]+$/, ''));
  for (const m of materials) {
    const col = constants[textures.indexOf(m.getBaseColorTexture())], spec = m.getExtension('KHR_materials_specular');
    if (col) m.setBaseColorFactor(m.getBaseColorFactor().map((n, i) => n * (i === 3 ? col[3] / 255 : linear(col[i])))).setBaseColorTexture(null);
    const gloss = spec && constants[textures.indexOf(spec.getSpecularTexture())];
    if (gloss) spec.setSpecularFactor(spec.getSpecularFactor() * gloss[3] / 255).setSpecularTexture(null);
  }
  if (mobile) {
    // The VIP leather and facade grain are nearly solid at handset distance. Sample the
    // actual source swatches; these materials need no maps or extra UV streams on Low.
    for (const mi of [34,39,40]) {
      const m=materials[mi], tex=m.getBaseColorTexture(), rgb=await sharp(tex.getImage()).resize(1,1).toColourspace('srgb').removeAlpha().raw().toBuffer();
      m.setBaseColorFactor(m.getBaseColorFactor().map((v,i)=>i<3?v*linear(rgb[i]):v)).setBaseColorTexture(null);
    }
    materials[1].setRoughnessFactor(.75); materials[13].setRoughnessFactor(.75);
    for (const [i,m] of materials.entries()) if (i < 41 && m.getAlphaMode()==='OPAQUE' && !m.getBaseColorTexture()) {
      m.setExtension('KHR_materials_specular',null).setRoughnessFactor(.68).setMetallicFactor(.05);
    }
  }
  await pitchPaint(doc,materials,emit,mobile);

  // Known bent plate: the reference chair is 0.47 m wide at the hinge and 0.39 m at the
  // two tips; the seat pan projects 0.40 m. The alpha atlas is a tile, not a stand impostor.
  const seat = materials[17].setDoubleSided(true).setAlphaMode('MASK').setAlphaCutoff(.45);
  const maskSize = 128, mask = Buffer.alloc(maskSize * maskSize * 4, 255), pitch = .49;
  for (let y = 0; y < maskSize; y++) for (let x = 0; x < maskSize; x++) {
    const v = (y + .5) / maskSize, w = .47 - .08 * Math.max(0, 2 * v - 1);
    mask[(y * maskSize + x) * 4 + 3] = Math.abs((x + .5) / maskSize - .5) * pitch <= w / 2 ? 255 : 0;
  }
  seat.setBaseColorTexture(doc.createTexture('SeatPlateMask').setMimeType('image/png').setImage(await sharp(mask, { raw: {width: maskSize, height: maskSize, channels: 4} }).png().toBuffer()));
  const chairBatches = new Map();
  for (const row of chairs) for (let i = 0; i < row.length;) {
    const c = row[i], name = 'Seats' + sector(c.x, c.z);
    if (!chairBatches.has(name)) chairBatches.set(name, { p: [], uv: [], idx: [] });
    const { p, uv, idx } = chairBatches.get(name);
    let end = i + 1;
    while (end < row.length && Math.abs(row[end].t - row[end - 1].t - pitch) < .003) end++;
    const count = end - i, width = count === 1 ? pitch : (row[end - 1].t - c.t) * count / (count - 1);
    const a = p.length / 3;
    for (const [depth, h, v] of [[0, 0, 1], [c.depth, -c.h, 0], [c.depth + .4, -c.h, 1]]) {
      for (const u of [-pitch / 2, width - pitch / 2]) {
        p.push(c.x + u * c.dx - depth * c.dz, c.y + h, c.z + u * c.dz + depth * c.dx);
        uv.push(u < 0 ? 0 : count, v);
      }
    }
    idx.push(a, a+1, a+2, a+1, a+3, a+2, a+2, a+3, a+4, a+3, a+5, a+4);
    i = end;
  }
  for (const [name, g] of chairBatches) emit(name, seat, g.p, g.uv, g.idx);

  const groupCounts = new Map();
  for (const mesh of gltf.meshes) {
    const p = mesh.primitives[0], mi = p.material, m = materials[mi];
    if ((p.mode ?? 4) !== 4 || [17,22,48].includes(mi)) continue; // CAD overlays, baked chairs/paint, 1,560 six-centimetre bolts.
    const pitchLevel = mi >= 43 && mi <= 53, dugout = mi >= 54 && mi <= 59;
    const textured = !!m.getBaseColorTexture() || !!m.getExtension('KHR_materials_specular')?.getSpecularTexture();
    const grain = textured && [1,13,39].includes(mi), ps = accessor(p.attributes.POSITION), ids = accessor(p.indices);
    const tx = textured && !grain ? accessor(p.attributes.TEXCOORD_0) : null;
    const pos = [], uv = [], remap = new Uint32Array(ps.length / 3), verts = new Map();
    // Reunite the face-split CAD topology before edge collapse. UV seams on real maps stay split.
    const grid = pitchLevel || mi===41 || mi===42 ? .0001 : dugout ? (mobile ? .01 : .003) :
      [2,7,8,9,10,18,38,39].includes(mi) ? (mobile ? .09 : .037) : (mobile ? .035 : .012);
    for (let v = 0; v < remap.length; v++) {
      const [x, rawY, z] = world(ps, v), y = Math.abs(rawY) < .00004 ? 0 : rawY;
      let key = `${Math.round(x/grid)},${Math.round(y/grid)},${Math.round(z/grid)}`;
      if (tx) key += `:${Math.round(tx[v*2]*1000)},${Math.round(tx[v*2+1]*1000)}`;
      if (!verts.has(key)) { verts.set(key, pos.length / 3); pos.push(x,y,z); if (tx) uv.push(tx[v*2],tx[v*2+1]); }
      remap[v] = verts.get(key);
    }
    // Some SketchUp surfaces explicitly contain both windings. For these material groups a
    // single two-sided shell replaces the paired triangles. Keep single-sided turf/backing.
    const twoSided = [0,1,2,8,9,10,13,16,18,23,38,39,46,47,50,51,52,53,60,61].includes(mi);
    if (twoSided) m.setDoubleSided(true);
    const idx = [], walking = [], seen = new Set(), radix = verts.size;
    for (let j=0; j<ids.length; j+=3) {
      const a=remap[ids[j]],b=remap[ids[j+1]],c=remap[ids[j+2]];
      if (a===b || b===c || c===a) continue;
      const lo=Math.min(a,b,c), hi=Math.max(a,b,c), mid=a+b+c-lo-hi;
      const face=((lo*radix+mid)*radix+hi)*2+(!twoSided && ((a>b)^(b>c)^(c>a)) ? 1 : 0);
      if (seen.has(face)) continue; seen.add(face);
      // Material 44 is the default white *underside* of the textured, tessellated playing surface.
      if (mi === 44 && pos[3*a+1]===0 && pos[3*b+1]===0 && pos[3*c+1]===0 &&
        (pos[3*b+2]-pos[3*a+2])*(pos[3*c]-pos[3*a]) <= (pos[3*b]-pos[3*a])*(pos[3*c+2]-pos[3*a+2])) continue;
      if (mi===1 || mi===13) {
        const y=pos[3*a+1], x=(pos[3*a]+pos[3*b]+pos[3*c])/3, z=Math.abs((pos[3*a+2]+pos[3*b+2]+pos[3*c+2])/3);
        const flat=Math.abs(y-pos[3*b+1])<.0002 && Math.abs(y-pos[3*c+1])<.0002;
        if (flat && [5.48,11.6,19.2].some(h=>Math.abs(y-h)<.0002)) { walking.push(a,b,c); continue; }
        // Concrete reverse faces underneath the authored stone tunnel ramps would poke
        // through mesh 30 if their vertices were clustered. The stone is the visible side.
        if (mi===1 && x>42 && x<72 && (z<2.55 || (z>52.9 && z<58.1)) &&
          [a,b,c].every(v=>Math.abs(pos[3*v+1]-Math.max(0,(pos[3*v]-47.5)*.03182))<.003)) continue;
      }
      idx.push(a,b,c);
    }
    if (!idx.length && !walking.length) continue;
    let idsOut = Uint32Array.from(idx);
    const xyz = Float32Array.from(pos), roof = [8,9,10,34,35,60,61].includes(mi);
    const bracket = mi === 18, vip = mi === 38 || mi === 39;
    if (!pitchLevel && mi !== 41 && mi !== 42 && idsOut.length > 48) {
      if (!dugout) idsOut = withoutFittings(xyz,idsOut,mi,mobile);
      if (!idsOut.length && !walking.length) continue;
      const error = dugout ? (mobile ? .023 : .008) : bracket ? (mobile ? .24 : .09) : vip ? (mobile ? .24 : .1) :
        roof ? (mobile ? .23 : .08) : (mobile ? .14 : .055);
      const ratio = bracket ? .009 : vip || roof ? (mobile ? .025 : .065) : dugout ? (mobile ? .12 : .32) : (mobile ? .045 : .12);
      [idsOut] = opt.simplify(idsOut, xyz, 3, Math.floor(idsOut.length * ratio / 3) * 3, error, ['ErrorAbsolute','Prune']);
      const cap=caps[mi]?.[mobile ? 1 : 0], target=Math.max(3,Math.floor(cap*ids.length/(3*sourceCounts[mi]))*3);
      if (cap && idsOut.length>target) {
        // Preserve the big structural faces in their authored positions (including aisle
        // landings, walls and concourse floors). Cluster only the remaining disconnected trim.
        const fixed=[],detail=[];
        if ([0,1,13,23,54,59].includes(mi)) {
          for (let i=0;i<idsOut.length;i+=3) {
            const a=3*idsOut[i],b=3*idsOut[i+1],c=3*idsOut[i+2];
            const ux=xyz[b]-xyz[a],uy=xyz[b+1]-xyz[a+1],uz=xyz[b+2]-xyz[a+2],vx=xyz[c]-xyz[a],vy=xyz[c+1]-xyz[a+1],vz=xyz[c+2]-xyz[a+2];
            const area=Math.hypot(uy*vz-uz*vy,uz*vx-ux*vz,ux*vy-uy*vx), horizontal=Math.abs(uz*vx-ux*vz)>.94*area;
            const keep=area>(dugout ? .22 : horizontal && (mi===1 || mi===13) ? 1.2 : 12);
            (keep?fixed:detail).push(a/3,b/3,c/3);
          }
          idsOut=Uint32Array.from(detail);
        }
        const desired=Math.min(idsOut.length, Math.max(target-fixed.length,3*Math.ceil(idsOut.length*.04/3)));
        const metres=dugout ? (mobile ? .16 : .08) : (mobile ? 2.5 : 1.15);
        if (idsOut.length>desired) [idsOut]=opt.simplifySloppy(idsOut,xyz,3,null,desired,metres/opt.getScale(xyz,3));
        if (fixed.length) { const both=new Uint32Array(fixed.length+idsOut.length); both.set(fixed); both.set(idsOut,fixed.length); idsOut=both; }
      }
    }
    if (walking.length) { const both=new Uint32Array(walking.length+idsOut.length); both.set(walking); both.set(idsOut,walking.length); idsOut=both; }
    groupCounts.set(mi,(groupCounts.get(mi)||0)+idsOut.length/3);
    // Split big material batches into four real culling bounds. Do not split the pitch or
    // cross-sector a scoreboard, goalpost, bench, etc. Those stay in their own small batches.
    const group = [45,48,49].includes(mi) ? 'Pitch' : pitchLevel ? 'GoalsAndTouchline' : dugout ? 'Dugouts' :
      mi === 41 || mi === 42 ? 'Scoreboards' : roof ? 'Canopy' : 'Bowl';
    const parts = new Map();
    for (let j=0; j<idsOut.length; j+=3) {
      const a=idsOut[j], b=idsOut[j+1], c=idsOut[j+2];
      const split = mobile ? [1,13].includes(mi) : [0,1,2,10,13,34,60].includes(mi);
      const s = split ? sector((pos[3*a]+pos[3*b]+pos[3*c])/3,(pos[3*a+2]+pos[3*b+2]+pos[3*c+2])/3) : '';
      if (!parts.has(s)) parts.set(s, []); parts.get(s).push(a,b,c);
    }
    for (const [s, part] of parts) {
      const compact = Uint32Array.from(part), [map,n] = opt.compactMesh(compact), pp = new Float32Array(n*3), tt = tx ? new Float32Array(n*2) : null;
      for (let old=0; old<map.length; old++) {
        const v=map[old]; if (v===0xffffffff) continue;
        pp.set(xyz.subarray(old*3,old*3+3),v*3); if (tt) { tt[v*2]=uv[old*2]; tt[v*2+1]=uv[old*2+1]; }
      }
      if (grain) emit(group+s,m,...projectGrain(pp,compact,mi===39 ? 4 : 1)); else emit(group+s,m,pp,tt,compact);
    }
  }
  await doc.transform(prune(), dedup(), palette({min: 3}), dedup());
  for (const mesh of root.listMeshes()) {
    const groups = new Map();
    for (const prim of mesh.listPrimitives()) {
      const k = root.listMaterials().indexOf(prim.getMaterial()) + ':' + prim.listSemantics().sort().join(',');
      if (!groups.has(k)) groups.set(k, []); groups.get(k).push(prim);
    }
    for (const list of groups.values()) if (list.length > 1) {
      mesh.addPrimitive(joinPrimitives(list)); for (const p of list) p.dispose();
    }
  }
  await doc.transform(prune());
  for (const tex of root.listTextures()) {
    if (tex.getName()==='AuthoredPitchPaint') continue;
    const n = tex.getName(), field = /Trawa|auto_1_|Color_B01/.test(n), alpha = /Mask|Palette|auto_3[78]_/.test(n);
    const limit = field ? (mobile ? 512 : 1024) : mobile ? 256 : 512;
    await compressTexture(tex, {encoder: sharp, targetFormat: 'webp', quality: mobile ? 73 : 84, effort: 80,
      resize: [limit,limit], ...(alpha ? {lossless:true} : {})});
  }
  doc.createExtension(EXTTextureWebP).setRequired(true);
  await doc.transform(draco({encodeSpeed: 5, decodeSpeed: 5, quantizePosition: 18, quantizeTexcoord: 18, quantizationVolume: 'mesh'}));
  const bytes=Buffer.from(await io.writeBinary(doc)), name=mobile?'stadium-mobile':'stadium', report=await audit(bytes);
  assert(report.bytes < (mobile ? 25_000_000 : 50_000_000));
  assert(report.triangles < (mobile ? 150_000 : 280_000) && report.primitives < (mobile ? 40 : 65));
  assert.equal(report.dracoPrimitives, report.primitives);
  assert(report.images.every(i => i.format === 'webp' && Math.max(i.width,i.height) <= (mobile ? 1024 : 2048)));
  await writeFile(new URL(`../public/models/${name}.glb`, import.meta.url), bytes);
  console.log(`${name}: ${bytes.length} bytes, ${report.triangles} triangles, ${report.vertices} vertices, ${report.primitives} draws, ${report.materials} materials, ${report.images.length} WebP (${report.imageBytes} bytes), SHA-256 ${report.sha256}`);
  if (process.env.STADIUM_PROFILE) console.log('Largest source groups (material:triangles):', [...groupCounts].sort((a,b)=>b[1]-a[1]).slice(0,14).map(a=>a.join(':')).join(' '));
  return report;
}

const high = await build(false), low = await build(true);
assert(low.triangles < high.triangles && low.imageBytes < high.imageBytes && low.bytes < high.bytes);
