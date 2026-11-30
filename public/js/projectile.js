(function () {
  'use strict';

  const RADIUS = 0.15;
  const HZ = 120;
  const EPS = 1e-9;
  const X = 1, Y = 2, Z = 4;

  function launch({ x, y, z }, dir, props, arenaHalf) {
    const limit = arenaHalf - RADIUS;
    if (Math.abs(x) > limit || Math.abs(z) > limit || y < RADIUS) return null;
    for (const [cx, cz, w, d, h] of props) {
      if (Math.abs(x - cx) < w / 2 + RADIUS && Math.abs(z - cz) < d / 2 + RADIUS && y < h + RADIUS) return null;
    }
    return { x, y, z, vx: dir[0] * 15, vy: dir[1] * 15 + 4, vz: dir[2] * 15 };
  }

  function slab(pos, speed, lo, hi) {
    if (speed === 0) return pos > lo && pos < hi ? [-Infinity, Infinity] : [Infinity, -Infinity];
    return speed > 0 ? [(lo - pos) / speed, (hi - pos) / speed] : [(hi - pos) / speed, (lo - pos) / speed];
  }

  function step(p, props, limit) {
    let left = 1 / HZ;
    p.vy -= 22 * left;
    for (let bounce = 0; bounce < 6 && left > EPS; bounce++) {
      let time = left, axes = 0;
      function contact(t, mask) {
        if (t < -EPS || t > time + EPS) return;
        if (t < time - EPS) axes = 0;
        time = Math.max(0, Math.min(time, t));
        axes |= mask;
      }

      if (p.vx) contact((Math.sign(p.vx) * limit - p.x) / p.vx, X);
      if (p.vz) contact((Math.sign(p.vz) * limit - p.z) / p.vz, Z);
      if (p.vy < 0) contact((RADIUS - p.y) / p.vy, Y);

      // Sweep the center through radius-expanded boxes; an edge can hit two faces at once.
      for (const [cx, cz, w, d, h] of props) {
        const [ix, ox] = slab(p.x, p.vx, cx - w / 2 - RADIUS, cx + w / 2 + RADIUS);
        const [iz, oz] = slab(p.z, p.vz, cz - d / 2 - RADIUS, cz + d / 2 + RADIUS);
        const [iy, oy] = slab(p.y, p.vy, -RADIUS, h + RADIUS);
        const enter = Math.max(ix, iy, iz);
        if (enter < Math.min(ox, oy, oz)) {
          contact(enter, (ix >= enter - EPS ? X : 0) | (iy >= enter - EPS ? Y : 0) | (iz >= enter - EPS ? Z : 0));
        }
      }

      p.x += p.vx * time;
      p.y += p.vy * time;
      p.z += p.vz * time;
      if (!axes) break;
      if (axes & X) p.vx *= -0.6;
      if (axes & Z) p.vz *= -0.6;
      if (axes & Y) {
        p.vy *= -0.35;
        p.vx *= 0.7;
        p.vz *= 0.7;
        if (p.kind === 'smoke' && p.vy < 3) return true;
        if (p.vy < 22 / HZ) p.vy = 0;
      }
      left -= time;
    }
    return false;
  }

  // Absolute age gives a server tick and any number of render frames the same trajectory.
  function advance(p, ageMs, props, arenaHalf) {
    const lifetime = p.kind === 'smoke' ? 2500 : 1600;
    const target = Math.floor(Math.min(ageMs, lifetime) * HZ / 1000);
    p.steps ??= 0;
    while (p.steps < target && !p.done) {
      p.steps++;
      p.done = step(p, props, arenaHalf - RADIUS);
    }
    return p.done || ageMs >= lifetime;
  }

  const api = { RADIUS, launch, advance };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.ProjectilePhysics = api;
})();
