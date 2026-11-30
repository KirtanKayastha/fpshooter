(function () {
  'use strict';

  const EPS = 1e-8;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

  function triangle(a, b, c) {
    const ex = b[0] - a[0], ey = b[1] - a[1], ez = b[2] - a[2];
    const fx = c[0] - a[0], fy = c[1] - a[1], fz = c[2] - a[2];
    const n = [ey * fz - ez * fy, ez * fx - ex * fz, ex * fy - ey * fx];
    const area = Math.hypot(...n);
    if (area < 1e-12) return null;
    for (let k = 0; k < 3; k++) n[k] /= area;
    let major = 0;
    for (let k = 1; k < 3; k++) if (Math.abs(n[k]) > Math.abs(n[major])) major = k;
    return { points: [a, b, c], n, plane: dot(n, a), u: (major + 1) % 3, v: (major + 2) % 3,
      sign: Math.sign(n[major]), min: a.map((s, k) => Math.min(s, b[k], c[k])),
      max: a.map((s, k) => Math.max(s, b[k], c[k])) };
  }

  function tree(faces) {
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const f of faces) for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], f.min[k]);
      max[k] = Math.max(max[k], f.max[k]);
    }
    if (faces.length <= 8) return { min, max, faces };
    let axis = 0;
    for (let k = 1; k < 3; k++) if (max[k] - min[k] > max[axis] - min[axis]) axis = k;
    faces.sort((a, b) => a.min[axis] + a.max[axis] - b.min[axis] - b.max[axis]);
    const mid = faces.length >> 1;
    return { min, max, left: tree(faces.slice(0, mid)), right: tree(faces.slice(mid)) };
  }

  function overlaps(min, max, box) {
    return min[0] <= box.max[0] && max[0] >= box.min[0] && min[1] <= box.max[1] &&
      max[1] >= box.min[1] && min[2] <= box.max[2] && max[2] >= box.min[2];
  }

  function visit(node, min, max, fn) {
    if (!overlaps(min, max, node)) return false;
    if (!node.faces) return visit(node.left, min, max, fn) || visit(node.right, min, max, fn);
    for (const f of node.faces) if (overlaps(min, max, f) && fn(f)) return true;
    return false;
  }

  // Project onto the best-conditioned coordinate plane; works for either winding.
  function inside(f, point) {
    const { points, u, v, sign } = f;
    for (let i = 0; i < 3; i++) {
      const a = points[i], b = points[(i + 1) % 3];
      if (sign * ((b[u] - a[u]) * (point[v] - a[v]) - (b[v] - a[v]) * (point[u] - a[u])) < -1e-10) return false;
    }
    return true;
  }

  // Closest vector from a triangle to an upright line segment (spine=0 is a sphere).
  // The closest pair is either a projection inside the face or lies on one of its edges.
  function separation(f, x, y, z, spine, out) {
    const n = f.n, d = n[0] * x + n[1] * y + n[2] * z - f.plane;
    const along = n[1] ? clamp(-d / n[1], 0, spine) : 0;
    const signed = d + n[1] * along;
    out[0] = x - n[0] * signed; out[1] = y + along - n[1] * signed; out[2] = z - n[2] * signed;
    if (inside(f, out)) {
      out[0] = n[0] * signed; out[1] = n[1] * signed; out[2] = n[2] * signed;
      return signed * signed;
    }
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
      const a = f.points[i], b = f.points[(i + 1) % 3];
      const ex = b[0] - a[0], ey = b[1] - a[1], ez = b[2] - a[2];
      const horizontal = ex * ex + ez * ez, proj = (x - a[0]) * ex + (z - a[2]) * ez;
      let t = horizontal ? clamp(proj / horizontal, 0, 1) : 0;
      const eyAt = a[1] + t * ey, sy = clamp(eyAt, y, y + spine);
      if (sy !== eyAt) t = clamp((proj + (sy - a[1]) * ey) / (horizontal + ey * ey), 0, 1);
      const vx = x - a[0] - t * ex, vy = sy - a[1] - t * ey, vz = z - a[2] - t * ez;
      const sq = vx * vx + vy * vy + vz * vz;
      if (sq < best) { best = sq; out[0] = vx; out[1] = vy; out[2] = vz; }
    }
    return best;
  }

  function sweepFace(f, origin, delta, radius, spine, limit, normal) {
    const d = dot(f.n, origin) - f.plane, end = d + f.n[1] * spine, vn = dot(f.n, delta);
    const lo = Math.min(d, end), hi = Math.max(d, end);
    if ((lo >= radius - EPS && vn >= -1e-12) || (hi <= EPS - radius && vn <= 1e-12)) return Infinity;
    let t = lo > radius ? (radius - lo) / vn : hi < -radius ? (-radius - hi) / vn : 0;
    // Conservative advancement: the current closest normal defines a separating
    // plane for these convex shapes. No contact can precede crossing that plane.
    for (let i = 0; i < 32 && t <= limit + EPS; i++) {
      const dist = Math.sqrt(separation(f, origin[0] + delta[0] * t, origin[1] + delta[1] * t,
        origin[2] + delta[2] * t, spine, normal));
      if (dist < 1e-12) {
        const side = Math.sign(d + (end - d) / 2) || -Math.sign(vn) || 1;
        for (let k = 0; k < 3; k++) normal[k] = side * f.n[k];
      } else for (let k = 0; k < 3; k++) normal[k] /= dist;
      const closing = -dot(normal, delta);
      if (closing <= 1e-12) break;
      if (dist <= radius + EPS) {
        // At a rounded edge, numerical convergence can report a merely tangent
        // contact as a ceiling. Only block a grazing sweep if it enters the skin.
        if (dist >= radius - EPS && closing < 0.001 * Math.hypot(...delta)) {
          const offset = [0, 0, 0], innerSq = (radius - EPS) ** 2;
          let a = t, b = limit, penetrates = false;
          for (let j = 0; j < 24; j++) {
            const mid = (a + b) * 0.5;
            const sq = separation(f, origin[0] + delta[0] * mid, origin[1] + delta[1] * mid,
              origin[2] + delta[2] * mid, spine, offset);
            if (sq < innerSq) { penetrates = true; break; }
            if (dot(offset, delta) < 0) a = mid; else b = mid;
          }
          if (!penetrates) return Infinity;
        }
        return clamp(t, 0, 1);
      }
      t += (dist - radius) / closing;
    }
    return Infinity;
  }

  function rayEntry(box, origin, dir, limit) {
    let lo = 0, hi = limit;
    for (let k = 0; k < 3; k++) {
      if (dir[k] === 0) {
        if (origin[k] < box.min[k] - EPS || origin[k] > box.max[k] + EPS) return Infinity;
      } else {
        const a = (box.min[k] - origin[k]) / dir[k], b = (box.max[k] - origin[k]) / dir[k];
        lo = Math.max(lo, Math.min(a, b)); hi = Math.min(hi, Math.max(a, b));
        if (lo > hi + EPS) return Infinity;
      }
    }
    return lo;
  }

  class MeshWorld {
    constructor(triangles) {
      const faces = [];
      for (const [a, b, c] of triangles) {
        const f = triangle(a, b, c);
        if (f) faces.push(f);
      }
      if (!faces.length) throw new Error('Arena scene contains no triangles');
      this.root = tree(faces);
      this.bounds = { min: this.root.min, max: this.root.max };
    }

    static fromGLB(input) {
      const bytes = ArrayBuffer.isView(input) ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength) : new Uint8Array(input);
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      const u32 = at => view.getUint32(at, true);
      if (bytes.length < 20 || u32(0) !== 0x46546c67 || u32(4) !== 2 || u32(8) !== bytes.length) throw new Error('Invalid arena GLB');
      let doc, binary, binLength;
      for (let at = 12; at < bytes.length;) {
        const length = u32(at), type = u32(at + 4); at += 8;
        if (at + length > bytes.length) throw new Error('Truncated GLB chunk');
        if (type === 0x4e4f534a) doc = JSON.parse(new TextDecoder().decode(bytes.subarray(at, at + length)));
        if (type === 0x004e4942) { binary = at; binLength = length; }
        at += length;
      }
      if (!doc || !binary) throw new Error('Missing GLB JSON or binary chunk');
      function accessor(id, indices) {
        const a = doc.accessors[id], b = doc.bufferViews[a.bufferView];
        if (a.sparse || b.buffer !== 0 || (indices ? a.type !== 'SCALAR' || ![5123, 5125].includes(a.componentType) :
          a.type !== 'VEC3' || a.componentType !== 5126)) throw new Error('Unsupported arena accessor');
        const size = indices ? (a.componentType === 5123 ? 2 : 4) : 12;
        const stride = b.byteStride || size, start = b.byteOffset || 0, offset = a.byteOffset || 0;
        if (stride < size || start + b.byteLength > binLength || offset + (a.count - 1) * stride + size > b.byteLength) {
          throw new Error('Arena accessor exceeds buffer view');
        }
        return Array.from({ length: a.count }, (_, i) => {
          const at = binary + start + offset + i * stride;
          if (indices) return size === 2 ? view.getUint16(at, true) : u32(at);
          return [view.getFloat32(at, true), view.getFloat32(at + 4, true), view.getFloat32(at + 8, true)];
        });
      }
      const triangles = [], positions = new Map();
      function add(id) {
        const node = doc.nodes[id];
        if (node.mesh !== undefined) for (const p of doc.meshes[node.mesh].primitives) {
          if ((p.mode ?? 4) !== 4) throw new Error('Arena mesh is not triangles');
          const id = p.attributes.POSITION;
          if (!positions.has(id)) positions.set(id, accessor(id, false));
          const pts = positions.get(id), indices = accessor(p.indices, true);
          if (indices.length % 3) throw new Error('Incomplete arena triangle');
          for (let i = 0; i < indices.length; i += 3) triangles.push([pts[indices[i]], pts[indices[i + 1]], pts[indices[i + 2]]]);
        }
        for (const child of node.children || []) add(child);
      }
      // The converter bakes the entire default scene into world-space identity nodes.
      for (const id of doc.scenes[doc.scene ?? 0].nodes) add(id);
      return new MeshWorld(triangles);
    }

    raycast(origin, dir, maxDistance) {
      let best = maxDistance;
      const point = [0, 0, 0];
      function trace(node, entry) {
        if (!Number.isFinite(entry) || entry > best) return;
        if (!node.faces) {
          const l = rayEntry(node.left, origin, dir, best), r = rayEntry(node.right, origin, dir, best);
          if (l <= r) { trace(node.left, l); trace(node.right, r); } else { trace(node.right, r); trace(node.left, l); }
          return;
        }
        for (const f of node.faces) {
          const v = dot(f.n, dir);
          if (Math.abs(v) < 1e-12) continue;
          const t = (f.plane - dot(f.n, origin)) / v;
          if (t < -EPS || t >= best) continue;
          for (let k = 0; k < 3; k++) point[k] = origin[k] + dir[k] * t;
          if (inside(f, point)) best = Math.max(0, t);
        }
      }
      trace(this.root, rayEntry(this.root, origin, dir, best));
      return best;
    }

    column(x, z) {
      const hits = [], point = [x, 0, z];
      visit(this.root, [x - EPS, -Infinity, z - EPS], [x + EPS, Infinity, z + EPS], f => {
        if (Math.abs(f.n[1]) < EPS) return;
        point[1] = (f.plane - f.n[0] * x - f.n[2] * z) / f.n[1];
        if (inside(f, point)) hits.push({ y: point[1], ny: f.n[1] });
      });
      return hits.sort((a, b) => a.y - b.y);
    }

    // Pair undersides with tops, not just an odd/even count: an open floor or
    // a single sheet of catwalk does not make the entire room below it solid.
    insideSolid(origin, hits = this.column(origin[0], origin[2])) {
      const bottoms = [];
      for (let i = 0; i < hits.length;) {
        const y = hits[i].y;
        let up = false, down = false;
        do {
          if (hits[i].ny > 0) up = true; else down = true;
        } while (++i < hits.length && hits[i].y < y + 1e-5);
        if (up && bottoms.length) {
          const bottom = bottoms.pop();
          if (origin[1] > bottom + EPS && origin[1] < y - EPS) return true;
        }
        if (down) bottoms.push(y);
      }
      return false;
    }

    // origin is the lower sphere center; the other center is spine metres above it.
    sweepCapsule(origin, delta, radius, spine = 0) {
      const min = origin.map((s, k) => s + Math.min(0, delta[k]) - radius - EPS);
      const max = origin.map((s, k) => s + Math.max(0, delta[k]) + radius + EPS);
      max[1] += spine;
      const normal = [0, 0, 0];
      let hit = null;
      visit(this.root, min, max, f => {
        const t = sweepFace(f, origin, delta, radius, spine, hit ? hit.time : 1, normal);
        if (Number.isFinite(t) && (!hit || t < hit.time - EPS || (t <= hit.time + EPS && Math.abs(f.n[1]) > hit.faceUp))) {
          hit = { time: t, normal: normal.slice(), faceUp: Math.abs(f.n[1]) };
        }
      });
      return hit;
    }

    overlapsCapsule(origin, radius, spine = 0, tolerance = 1e-6) {
      const min = origin.map(s => s - radius), max = origin.map(s => s + radius);
      max[1] += spine;
      const normal = [0, 0, 0], sq = (radius - tolerance) ** 2;
      return visit(this.root, min, max, f => separation(f, origin[0], origin[1], origin[2], spine, normal) < sq);
    }
  }

  if (typeof module !== 'undefined' && module.exports) module.exports = MeshWorld;
  else globalThis.MeshWorld = MeshWorld;
})();
