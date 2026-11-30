// node tools/build-stadium-collision.mjs (offline; does not use the visual LODs).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Document, NodeIO } from '@gltf-transform/core';
import { MeshoptSimplifier } from 'meshoptimizer';

const source = readFileSync(new URL('../3d/modern_stadium.glb', import.meta.url));
const jsonEnd = 20 + source.readUInt32LE(12);
const src = JSON.parse(source.toString('utf8', 20, jsonEnd));
const output = fileURLToPath(new URL('../public/models/stadium-collision.glb', import.meta.url));
const groups = new Map();

function attribute(id) {
  const a = src.accessors[id], v = src.bufferViews[a.bufferView];
  const Type = { 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }[a.componentType];
  const size = { SCALAR: 1, VEC3: 3 }[a.type];
  if (!Type || !size || (v.byteStride && v.byteStride !== size * Type.BYTES_PER_ELEMENT)) {
    throw new Error(`Unexpected stadium accessor ${id}`);
  }
  return new Type(source.buffer, source.byteOffset + jsonEnd + 8 + (v.byteOffset || 0) + (a.byteOffset || 0), a.count * size);
}

function triangle(name, a, b, c, up = false) {
  let g = groups.get(name);
  if (!g) groups.set(name, g = { positions: [], indices: [], vertices: new Map(), faces: new Set() });
  const ids = [a, b, c].map(p => {
    const mm = p.map(n => Math.round(n * 1000)), key = mm.join(',');
    let id = g.vertices.get(key);
    if (id === undefined) {
      g.vertices.set(key, id = g.positions.length / 3);
      g.positions.push(...mm.map(n => n / 1000));
    }
    return id;
  });
  const sorted = ids.toSorted((i, j) => i - j);
  if (sorted[0] === sorted[1] || sorted[1] === sorted[2]) return;
  const key = sorted.join(',');
  if (g.faces.has(key)) return;
  g.faces.add(key);
  // Open walkways at different heights must not classify the air between them as solid.
  const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2]);
  if (up && ny < 0) ids.reverse();
  g.indices.push(...ids);
}

function quad(name, a, b, c, d, up = false) {
  triangle(name, a, b, c, up);
  triangle(name, a, c, d, up);
}

// Pitch and apron share edges, not overlapping paint/decal triangles. The four
// 3.6 m corner arcs are concentric with the concrete bowl's surveyed returns.
function floorRect(name, x1, z1, x2, z2, y = 0) {
  quad(name, [x1,y,z1], [x1,y,z2], [x2,y,z2], [x2,y,z1], true);
}
const grass = 'Trawa_03_1_apron', cornerSteps = 10;
floorRect('Trawa_03_1_pitch', -34.15, -52.8, 34.15, 52.8);
floorRect(grass, -39, -52.8, -34.15, 52.8);
floorRect(grass, 34.15, -52.8, 39, 52.8);
floorRect(grass, -39, -62.1, 39, -52.8);
floorRect(grass, -39, 52.8, 39, 62.1);
floorRect(grass, -42.6, -58.5, -39, 58.5);
floorRect(grass, 39, -58.5, 42.6, 58.5);
for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
  const p = t => [sx * (39 + 3.6 * Math.cos(t)), 0, sz * (58.5 + 3.6 * Math.sin(t))];
  for (let i = 0; i < cornerSteps; i++) triangle(grass, [sx*39,0,sz*58.5],
    p(i*Math.PI/(2*cornerSteps)), p((i+1)*Math.PI/(2*cornerSteps)), true);
}

// A station is [centreX, centreZ, outwardX, outwardZ]. The surveyed ends are
// 19.5 m farther out than the sides at every radius, including the roof.
const stations = [];
for (const [i, cx, cz] of [[0,39,58.5], [1,-39,58.5], [2,-39,-58.5], [3,39,-58.5]]) {
  for (let j = 0; j <= cornerSteps; j++) {
    const a = (i + j/cornerSteps) * Math.PI/2;
    stations.push([cx, cz, Math.cos(a), Math.sin(a)]);
  }
}
const bowl = [...stations, ...[-58,-53,-2.5,2.5,53,58].map(z => [39,z,1,0])];
function section(name, path, profile, accept = () => true) {
  for (let i = 0; i < path.length; i++) {
    const a = path[i], b = path[(i+1) % path.length];
    const at = ([cx,cz,nx,nz], [w,y]) => [cx + nx*(w-39), y, cz + nz*(w-39)];
    for (let j = 1; j < profile.length; j++) {
      const l = profile[j-1], r = profile[j];
      if (accept(a,b,l,r)) quad(name, at(a,l), at(b,l), at(b,r), at(a,r));
    }
  }
}

function flight(name, w, y, rows, rise, accept) {
  const profile = [];
  for (let i = 0; i < rows; i++) profile.push([w+i*.8,y+i*rise], [w+(i+1)*.8,y+i*rise]);
  section(name, bowl, profile, accept);
}

const lower = 'Beton_16_lower_terraces', upper = 'Beton_16_3_upper_terraces';
// Seal the ground all the way to the exterior. Beyond the last eave a gentle
// return slope meets the catch, so a missed landing cannot lead under the pitch.
const catchY = -2;
section('Stadium_service_grade', stations, [[42.6,0],[90.71,0],[93.5,catchY]]);
const openEntries = (a,b,l,r) => {
  const z = Math.abs((a[1]+b[1])/2);
  const opening = z < 2.5 ? 45.8 : z > 53 && z < 58 ? 47.4 : 0;
  return !(a[2] > .999 && b[2] > .999 && l[0] < opening && r[0] <= opening);
};
section(lower, bowl, [[42.6,0],[42.6,1.16]], openEntries);
flight(lower, 42.6, 1.16, 12, .36, openEntries);
section(lower, bowl, [[52.2,5.12],[52.2,5.48],[87.0,5.48],[87.0,5.28],[52.2,5.28]]);

// The east centre recess stops at a wall; the two wider end passages continue
// under the stands. A single solid bowl would block all three from the pitch.
quad(lower, [45.9,0,-2.5],[45.9,0,2.5],[45.9,2.6,2.5],[45.9,2.6,-2.5]);
for (const sign of [-1,1]) {
  const z1 = sign*53, z2 = sign*58;
  const jamb = sign*2.5;
  quad(lower, [42.6,0,jamb],[45.9,0,jamb],[45.9,2.6,jamb],[42.6,1.16,jamb]);
  // The terrace underside is the tunnel ceiling. The separate authored pavement below rises to meet the exterior.
  for (const z of [z1,z2]) {
    quad(lower, [42.6,0,z],[52.2,0,z],[52.2,5.28,z],[42.6,1.16,z]);
    quad(lower, [52.2,0,z],[73.1,0,z],[73.1,5.28,z],[52.2,5.28,z]);
  }
}

// Three distinct storeys: a concourse under the middle/upper decks is open
// even where the stepped seating continues uninterrupted above it.
section(upper, bowl, [[58.64,7.9],[58.64,8.4]]);
flight(upper, 58.64, 8.4, 16, .4);
section(upper, bowl, [[71.44,14.4],[71.44,14.8]]);
flight(upper, 71.44, 14.8, 10, .44);
section(upper, bowl, [[79.44,18.76],[79.44,19.2],[81.44,19.2],[81.44,19],[79.44,19],
  [71.44,14.4],[58.64,7.9]]);
section(upper, bowl, [[65.2,11.4],[65.2,11.6],[81.44,11.6],[81.44,11.4]]);
section('Outside_cladding', stations, [[87.0,11.6],[90.71,27.7]]);

// Straight seating bays are 13 m long. The one-metre Color_I08/C04 stairs
// have two small treads per concrete row. A capsule follows their nosing line,
// rather than catching on the individual painted tread edges on every stride.
const aisles = [];
for (const s of [-1,1]) {
  for (let z = -52; z <= 52; z += 13) aisles.push([s*39,z,s,0]);
  for (let x = -32.5; x <= 32.5; x += 13) aisles.push([x,s*58.5,0,s]);
}
const stepName = 'Colour_inlaid_aisle_steps';
for (const [cx,cz,nx,nz] of aisles) {
  const p = (w,y,side) => [cx+nx*(w-39)-nz*side,y,cz+nz*(w-39)+nx*side];
  const recessed = nx === 1 && cz === 0;
  const bands = [[recessed ? 45.8 : 42.6,recessed ? 2.6 : 1.16,52.2,5.48], [58.64,8.4,71.44,14.8], [71.44,14.8,79.44,19.2]];
  for (const [w,y,W,Y] of bands) quad(stepName, p(w,y,-.5),p(w,y,.5),p(W,Y,.5),p(W,Y,-.5),true);
  // The final chair backs reach 19.56 m, above the 19.20 m rear landing.
  for (const [a,b] of [[-6.5,-.55],[.55,6.5]]) {
    quad(upper,p(79.08,18.76,a),p(79.08,18.76,b),p(79.16,19.56,b),p(79.16,19.56,a),true);
    quad(upper,p(79.16,19.56,a),p(79.16,19.56,b),p(79.44,19.56,b),p(79.44,19.56,a),true);
    quad(upper,p(79.44,19.56,a),p(79.44,19.56,b),p(79.44,19.2,b),p(79.44,19.2,a));
  }
}

// Capture the longitudinal roof profile from the original Color_D04/A06
// shells, not the decorative trusses or the render LOD. Extrude one light
// shell across each real arch bay. Ditto for the exposed east dugout frames.
const roofCut = [], dugoutPoints = [];
for (const mesh of src.meshes) for (const p of mesh.primitives) {
  if ((p.mode ?? 4) !== 4) continue;
  const material = src.materials[p.material].name;
  const step = ['Color_I08', 'Color_C04'].includes(material);
  const board = ['auto_15', 'auto_25', 'auto_1', 'auto_30'].includes(material);
  let name;
  if (step) name = stepName;
  else if (material === 'Kostka_17') name = 'Field_tunnel_pavement';
  else if (board) name = 'Touchline_advertising';
  else if (['auto_36', 'auto_37', 'auto_38', 'auto_39'].includes(material)) name = 'Goals_posts_crossbars_and_nets';
  else if (material === 'auto_416') name = 'Dugout_covers';
  else if (['Color_D04', 'Color_A06'].includes(material)) name = 'Roof_shell_and_inner_rim';
  else continue;

  const pos = attribute(p.attributes.POSITION), idx = attribute(p.indices), points = [];
  const point = id => points[id] ??= [pos[3*id]*.0254-30.6, pos[3*id+2]*.0254+1.5, 52.4-pos[3*id+1]*.0254];
  if (name === 'Dugout_covers') {
    for (let i = 0; i < pos.length/3; i++) {
      const [x,y,z] = point(i);
      if (z >= 9.392 && z <= 9.435) dugoutPoints.push([x,y]);
    }
    continue;
  }
  for (let i = 0; i < idx.length; i += 3) {
    const a = point(idx[i]), b = point(idx[i+1]), c = point(idx[i+2]);
    if (name === 'Roof_shell_and_inner_rim') {
      const cut = [];
      for (const [u,v] of [[a,b],[b,c],[c,a]]) {
        if ((u[2] < 20.37) === (v[2] < 20.37)) continue;
        const t = (20.37-u[2])/(v[2]-u[2]);
        cut.push([u[0]+t*(v[0]-u[0]),u[1]+t*(v[1]-u[1])]);
      }
      if (cut.length === 2 && cut[0][0] > 0) roofCut.push(cut);
      continue;
    }
    if (step) {
      // Straight flights were reduced above. Keep the actual fan-shaped
      // treads on the curved corner returns, where interval and heading vary.
      if (Math.abs(a[0]) < 39 || Math.abs(a[2]) < 58.5) continue;
      if (Math.max(a[1],b[1],c[1])-Math.min(a[1],b[1],c[1]) > .004) continue;
    } else if (board) {
      const top = Math.max(a[1],b[1],c[1]);
      if (top < .1 || top > 1.1 || Math.max(Math.abs(a[0]-b[0]),Math.abs(b[0]-c[0]),Math.abs(a[2]-b[2]),Math.abs(b[2]-c[2])) < .25) continue;
    }
    triangle(name, a, b, c, step || name === 'Field_tunnel_pavement');
  }
}

// Reduce a measured x/y polyline by perpendicular distance in metres.
function simplify(line, error) {
  if (line.length < 3) return line;
  const [x,y] = line[0], [X,Y] = line.at(-1), length = Math.hypot(X-x,Y-y);
  let at = 0, worst = error;
  for (let i = 1; i < line.length-1; i++) {
    const d = Math.abs((X-x)*(line[i][1]-y)-(Y-y)*(line[i][0]-x))/length;
    if (d > worst) { worst = d; at = i; }
  }
  return at ? [...simplify(line.slice(0,at+1),error).slice(0,-1), ...simplify(line.slice(at),error)] : [line[0],line.at(-1)];
}

const widths = [...new Set(roofCut.flat().map(([x]) => x))].sort((a,b) => a-b);
const soffit = [], roofTop = [];
for (const x of widths) {
  const ys = [];
  for (const [[a,b],[c,d]] of roofCut) {
    if (x < Math.min(a,c) || x > Math.max(a,c) || a === c) continue;
    ys.push(b+(d-b)*(x-a)/(c-a));
  }
  if (ys.length) { soffit.push([x,Math.min(...ys)]); roofTop.push([x,Math.max(...ys)]); }
}
if (widths[0] < 43 || widths[0] > 45 || widths.at(-1) < 90 || widths.at(-1) > 91) throw new Error('Unexpected roof section');
section('Roof_shell_and_inner_rim', stations, [...simplify(roofTop,.065), ...simplify(soffit,.065).reverse(), roofTop[0]]);

// Upper convex chain of one actual curved shelter rib. Close only the ends and
// rear; a solid box would block a crouched player entering from the pitch.
const hull = [];
for (const p of dugoutPoints.sort((a,b) => a[0]-b[0] || a[1]-b[1])) {
  while (hull.length >= 2) {
    const [a,b] = hull.slice(-2);
    if ((b[0]-a[0])*(p[1]-a[1]) < (b[1]-a[1])*(p[0]-a[0])) break;
    hull.pop();
  }
  hull.push(p);
}
const canopy = simplify(hull.slice(hull.findIndex(p => p[1] > 1.45)),.025);
if (canopy.length < 3 || canopy.at(-1)[0] < 41.4) throw new Error('Unexpected dugout section');
for (const sign of [-1,1]) {
  const z1 = sign*8.35, z2 = sign*16.78, cover = 'Dugout_covers';
  for (let i = 1; i < canopy.length; i++) {
    const [x,y] = canopy[i-1], [X,Y] = canopy[i];
    quad(cover, [x,y,z1],[x,y,z2],[X,Y,z2],[X,Y,z1],true);
    if (Math.abs(X-x) > .001) {
      for (const z of [z1,z2]) quad(cover, [x,0,z],[x,y,z],[X,Y,z],[X,0,z]);
    }
  }
  const [x,y] = canopy.at(-1);
  quad(cover, [x,0,z1],[x,y,z1],[x,y,z2],[x,0,z2]);
}

// A fall catch and four outside faces, not a ceiling over the open pitch or a
// box around the touchlines. The real eaves end at +/-90.71 by +/-110.21 m.
const safety = 'Outside_envelope_containment', hx = 94, hz = 114, top = 48;
floorRect(safety, -hx, -hz, hx, hz, catchY);
const corners = [[-hx,-hz], [-hx,hz], [hx,hz], [hx,-hz]];
for (let i = 0; i < 4; i++) {
  const [x,z] = corners[i], [X,Z] = corners[(i+1)%4];
  quad(safety, [x,catchY,z], [X,catchY,Z], [X,top,Z], [x,top,z]);
}

const doc = new Document(), scene = doc.createScene('Stadium collision (metres)'), buffer = doc.createBuffer();
const collider = doc.createMaterial('Collision').setDoubleSided(true);
await MeshoptSimplifier.ready;
let triangles = 0;
for (const [name, g] of groups) {
  const pos = Float32Array.from(g.positions);
  let ids = Uint32Array.from(g.indices);
  if (name.startsWith('Goals') || name === stepName) {
    [ids] = MeshoptSimplifier.simplify(ids, pos, 3, 0, .012, ['ErrorAbsolute']);
  }
  const remap = new Map(), packed = [], dense = ids.map(id => {
    if (!remap.has(id)) {
      remap.set(id, remap.size);
      packed.push(pos[3*id], pos[3*id+1], pos[3*id+2]);
    }
    return remap.get(id);
  });
  const prim = doc.createPrimitive().setMaterial(collider)
    .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(Float32Array.from(packed)).setBuffer(buffer))
    .setIndices(doc.createAccessor().setType('SCALAR').setArray(remap.size < 65536 ? Uint16Array.from(dense) : dense).setBuffer(buffer));
  scene.addChild(doc.createNode(name).setMesh(doc.createMesh(name).addPrimitive(prim)));
  triangles += ids.length / 3;
}
await new NodeIO().write(output, doc);
console.log(`stadium-collision.glb: ${triangles} triangles, ${groups.size} indexed parts`);
