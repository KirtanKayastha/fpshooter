(function () {
  'use strict';
  const RADIUS = 0.15, HZ = 120;

  function launch({ x, y, z }, dir, world) {
    const origin = [x, y, z], { min, max } = world.bounds;
    if (x < min[0] || x > max[0] || z < min[2] || z > max[2] || y < min[1] ||
        world.overlapsCapsule(origin, RADIUS) || world.insideSolid(origin)) return null;
    return { x, y, z, vx: dir[0] * 15, vy: dir[1] * 15 + 4, vz: dir[2] * 15 };
  }

  function step(p, world) {
    let left = 1 / HZ;
    p.vy -= 22 * left;
    for (let i = 0; i < 6 && left > 1e-9; i++) {
      const d = [p.vx * left, p.vy * left, p.vz * left];
      const hit = world.sweepCapsule([p.x, p.y, p.z], d, RADIUS);
      const t = hit ? hit.time : 1;
      p.x += d[0] * t; p.y += d[1] * t; p.z += d[2] * t;
      if (!hit) break;
      const [nx, ny, nz] = hit.normal, inward = p.vx * nx + p.vy * ny + p.vz * nz;
      const ground = ny > 0.6, friction = ground ? 0.7 : 1;
      const rebound = -(ground ? 0.35 : 0.6) * inward;
      if (ground && p.kind === 'smoke' && rebound < 3) return true;
      const normalSpeed = ground && rebound < 22 / HZ ? 0 : rebound;
      p.vx = (p.vx - inward * nx) * friction + normalSpeed * nx;
      p.vy = (p.vy - inward * ny) * friction + normalSpeed * ny;
      p.vz = (p.vz - inward * nz) * friction + normalSpeed * nz;
      left *= 1 - t;
    }
    return false;
  }

  function advance(p, ageMs, world) {
    const lifetime = p.kind === 'smoke' ? 2500 : 1600;
    const target = Math.floor(Math.min(ageMs, lifetime) * HZ / 1000);
    p.steps ??= 0;
    while (p.steps < target && !p.done) {
      p.steps++;
      p.done = step(p, world);
    }
    return p.done || ageMs >= lifetime;
  }

  const api = { RADIUS, launch, advance };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.ProjectilePhysics = api;
})();
