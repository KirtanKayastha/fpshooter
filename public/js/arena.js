(function () {
  'use strict';
  const config = typeof module !== 'undefined' && module.exports ? require('./game-config') : globalThis.GameConfig;
  const { radius: RADIUS, height: HEIGHT, eyeHeight: EYE, crouchDrop: DROP, boost: BOOST } = config;
  const GRAVITY = config.gravity ?? 24, JUMP = config.jumpSpeed ?? 6.8;
  const STEP = config.stepHeight ?? 0.34, WALKABLE = Math.cos(Math.PI / 4), EPS = 1e-6;
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const spine = crouch => HEIGHT - DROP * (crouch || 0) - 2 * RADIUS;
  const center = p => [p.x, p.feetY + RADIUS, p.z];
  const sweep = (p, world, delta) => world.sweepCapsule(center(p), delta, RADIUS, spine(p.crouch));
  const stable = hit => hit && hit.normal[1] >= WALKABLE - EPS;
  const spawns = new WeakMap();

  function playerAt(x, z, feetY = 0) {
    return { x, z, feetY, vx: 0, vy: 0, vz: 0, hook: null, coasting: false, grounded: true, jump2Used: false, crouch: 0 };
  }

  function inBounds(x, z, world) {
    const { min, max } = world.footprint || world.bounds;
    return x >= min[0] + RADIUS - EPS && x <= max[0] - RADIUS + EPS &&
      z >= min[2] + RADIUS - EPS && z <= max[2] - RADIUS + EPS;
  }

  function canStand(x, z, feetY, world, crouch = 0) {
    return inBounds(x, z, world) && !world.overlapsCapsule([x, feetY + RADIUS, z], RADIUS, spine(crouch)) &&
      !world.insideSolid([x, feetY + (HEIGHT - DROP * crouch) / 2, z]);
  }

  // Local lower-cap probe only. Never pull a player up onto a different storey.
  function supportHeight(x, z, feetY, world, up = STEP, down = STEP) {
    const hit = world.sweepCapsule([x, feetY + up + RADIUS, z], [0, -up - down, 0], RADIUS);
    return stable(hit) ? feetY + up - (up + down) * hit.time : null;
  }

  function spawnPoints(world) {
    if (spawns.has(world)) return spawns.get(world);
    if (world.spawnPoints?.length) {
      const points = world.spawnPoints.map(([x, y, z]) => {
        const feetY = supportHeight(x, z, y, world);
        if (feetY === null || Math.abs(feetY - y) > STEP || !canStand(x, z, feetY, world)) {
          throw new Error(`Map spawn has no standing clearance at ${x}, ${y}, ${z}`);
        }
        return Object.freeze({ x, z, feetY });
      });
      spawns.set(world, Object.freeze(points));
      return points;
    }
    const { min, max } = world.footprint || world.bounds;
    const points = [], nx = Math.max(1, Math.ceil((max[0] - min[0]) / 2)), nz = Math.max(1, Math.ceil((max[2] - min[2]) / 2));
    const exits = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (let ix = 0; ix < nx; ix++) for (let iz = 0; iz < nz; iz++) {
      const x = min[0] + (ix + 0.5) * (max[0] - min[0]) / nx, z = min[2] + (iz + 0.5) * (max[2] - min[2]) / nz;
      if (!inBounds(x, z, world)) continue;
      const hits = world.column(x, z);
      let last = -Infinity;
      for (const hit of hits) {
        if (hit.ny < WALKABLE || hit.y < last + 0.02) continue;
        const feetY = supportHeight(x, z, hit.y, world);
        if (feetY === null || Math.abs(feetY - hit.y) > RADIUS * 0.5 ||
          world.insideSolid([x, feetY + HEIGHT / 2, z], hits) ||
          world.overlapsCapsule([x, feetY + RADIUS, z], RADIUS, spine(0))) continue;
        // Reserve a metre of supported floor around a spawn. Decorative tower
        // caps can fit a capsule but must not strand players or pickups there.
        if (exits.some(([dx, dz]) =>
          !world.column(x + dx, z + dz).some(h => h.ny >= WALKABLE && Math.abs(h.y - hit.y) <= STEP))) continue;
        points.push(Object.freeze({ x, z, feetY }));
        last = feetY;
      }
    }
    if (!points.length) throw new Error('Arena has no supported standing spawn');
    spawns.set(world, Object.freeze(points));
    return points;
  }

  function spawnPoint(world) {
    const points = spawnPoints(world);
    return { ...points[Math.floor(Math.random() * points.length)] };
  }

  function fitCrouch(p, world, requested) {
    requested = clamp(requested || 0, 0, 1);
    const rise = DROP * (1 - requested);
    if (!rise) { p.crouch = requested; return; }
    // Standing up moves only the top cap; a low lintel can allow partial extension.
    const head = [p.x, p.feetY + HEIGHT - DROP - RADIUS, p.z];
    const hit = world.sweepCapsule(head, [0, rise, 0], RADIUS);
    p.crouch = hit ? 1 - (1 - requested) * hit.time : requested;
  }

  function jump(p, canDoubleJump) {
    if (!p.grounded && (!canDoubleJump || p.jump2Used)) return false;
    p.jump2Used = !p.grounded;
    p.vy = JUMP * (p.jump2Used ? 2 : 1);
    p.grounded = false;
    return true;
  }

  function land(p) { p.grounded = true; p.vy = 0; p.jump2Used = false; }

  function tryStep(p, dx, dz, world) {
    const ceiling = sweep(p, world, [0, STEP, 0]);
    const rise = STEP * (ceiling ? ceiling.time : 1);
    if (rise < EPS) return false;
    const raised = { ...p, feetY: p.feetY + rise };
    const ahead = sweep(raised, world, [dx, 0, dz]);
    if (ahead && ahead.time < 1 - EPS) return false;
    raised.x += dx; raised.z += dz;
    const floor = sweep(raised, world, [0, -rise - EPS, 0]);
    // At the lip of a tread the cap normal is round, but a real walkable face
    // must support it. A sequence of short steps cannot scale a steep wall.
    if (!floor || floor.normal[1] <= EPS || floor.faceUp < WALKABLE - EPS) return false;
    p.x = raised.x; p.z = raised.z; p.feetY = raised.feetY - (rise + EPS) * floor.time;
    land(p);
    return true;
  }

  function horizontal(p, dx, dz, world) {
    for (let i = 0; i < 4 && dx * dx + dz * dz > EPS * EPS; i++) {
      const hit = sweep(p, world, [dx, 0, dz]);
      if (!hit) { p.x += dx; p.z += dz; break; }
      p.x += dx * hit.time; p.z += dz * hit.time;
      dx *= 1 - hit.time; dz *= 1 - hit.time;
      if (p.grounded && tryStep(p, dx, dz, world)) return;
      const [nx, , nz] = hit.normal, horizontalSq = nx * nx + nz * nz;
      if (horizontalSq < EPS * EPS) break;
      const into = (dx * nx + dz * nz) / horizontalSq;
      dx -= into * nx; dz -= into * nz;
    }
    if (p.grounded) {
      const floor = sweep(p, world, [0, -STEP - EPS, 0]);
      if (stable(floor)) p.feetY -= (STEP + EPS) * floor.time;
      else p.grounded = false;
    }
  }

  function moveHorizontal(p, dx, dz, world) {
    const { min, max } = world.footprint || world.bounds;
    dx = clamp(p.x + dx, min[0] + RADIUS, max[0] - RADIUS) - p.x;
    dz = clamp(p.z + dz, min[2] + RADIUS, max[2] - RADIUS) - p.z;
    // The sweep itself is continuous. Short walking strides also give the step
    // controller a chance to visit successive risers during a long input frame.
    const count = Math.max(1, Math.ceil(Math.hypot(dx, dz) / RADIUS));
    for (let i = 0; i < count; i++) horizontal(p, dx / count, dz / count, world);
  }

  function vertical(p, dy, world) {
    let delta = [0, dy, 0];
    for (let i = 0; i < 4; i++) {
      const hit = sweep(p, world, delta), t = hit ? hit.time : 1;
      p.x += delta[0] * t; p.feetY += delta[1] * t; p.z += delta[2] * t;
      if (!hit) break;
      if (dy > 0) { p.vy = 0; break; }
      if (stable(hit)) { land(p); break; }
      const n = hit.normal, into = delta[0] * n[0] + delta[1] * n[1] + delta[2] * n[2];
      delta = delta.map((s, k) => (s - into * n[k]) * (1 - t));
      if (Math.hypot(...delta) < EPS) break;
    }
  }

  function stepPlayer(p, world, dt, side, forward, yaw, speed = config.walkSpeed) {
    if (!(dt > 0)) return;
    const requested = p.crouch, steps = Math.ceil(dt * 60), h = dt / steps;
    speed /= Math.max(1, Math.hypot(side, forward));
    const dx = (Math.cos(yaw) * side - Math.sin(yaw) * forward) * speed * h;
    const dz = (-Math.sin(yaw) * side - Math.cos(yaw) * forward) * speed * h;
    for (let i = 0; i < steps; i++) {
      fitCrouch(p, world, requested);
      moveHorizontal(p, dx, dz, world);
      if (!p.grounded) {
        const dy = p.vy * h - GRAVITY * h * h / 2;
        p.vy -= GRAVITY * h;
        vertical(p, dy, world);
      }
      if (p.feetY < world.bounds.min[1] - HEIGHT * 2) Object.assign(p, playerAt(...spawnCoordinates(world)));
    }
  }

  // Inertial travel and rope corrections use the same capsule, headroom and map bounds as walking.
  function sweepMotion(p, world, delta, velocity) {
    fitCrouch(p, world, p.crouch);
    const { min, max } = world.footprint || world.bounds;
    for (const [axis, pos] of [[0, p.x], [2, p.z]]) {
      const end = clamp(pos + delta[axis], min[axis] + RADIUS, max[axis] - RADIUS);
      if (Math.abs(end - pos - delta[axis]) > EPS) velocity[axis] = 0;
      delta[axis] = end - pos;
    }
    let floor = false;
    for (let i = 0; i < 4 && Math.hypot(...delta) > EPS; i++) {
      const hit = sweep(p, world, delta), t = hit ? hit.time : 1;
      p.x += delta[0]*t; p.feetY += delta[1]*t; p.z += delta[2]*t;
      if (!hit) break;
      const n = hit.normal, into = Math.min(0, delta[0]*n[0]+delta[1]*n[1]+delta[2]*n[2]);
      const vn = Math.min(0, velocity[0]*n[0]+velocity[1]*n[1]+velocity[2]*n[2]);
      for (let k = 0; k < 3; k++) {
        delta[k] = (delta[k] - into*n[k])*(1-t);
        velocity[k] -= vn*n[k];
      }
      if (stable(hit)) floor = true;
    }
    p.grounded = velocity[1] <= EPS && (floor || stable(sweep(p, world, [0,-EPS*8,0])));
    if (p.grounded) p.jump2Used = false;
    if (p.feetY < world.bounds.min[1] - HEIGHT*2) {
      Object.assign(p, playerAt(...spawnCoordinates(world))); velocity.fill(0);
    }
  }

  function spawnCoordinates(world) {
    const { x, z, feetY } = spawnPoint(world);
    return [x, z, feetY];
  }

  function eyeHeight(p, crouch = p.crouch) {
    return p.feetY + EYE - DROP * Math.max(p.crouch || 0, crouch || 0);
  }

  function clearPath(a, b, world) {
    const hit = world.sweepCapsule(center(a), [b.x - a.x, b.feetY - a.feetY, b.z - a.z], RADIUS,
      spine(Math.max(a.crouch || 0, b.crouch || 0)));
    return !hit || hit.time >= 1 - EPS;
  }

  function interpolatePose(a, b, alpha, world) {
    alpha = clamp(alpha, 0, 1);
    if (!alpha) return a;
    if (alpha === 1) return b;
    const nearest = alpha < 0.5 ? a : b;
    if (!clearPath(a, b, world)) return nearest;
    const mix = (s, t) => s + (t - s) * alpha;
    const p = { x: mix(a.x, b.x), z: mix(a.z, b.z), feetY: mix(a.feetY, b.feetY), crouch: mix(a.crouch || 0, b.crouch || 0) };
    if (a.grounded && b.grounded) {
      const y = supportHeight(p.x, p.z, p.feetY, world);
      if (y === null) return nearest;
      p.feetY = y;
    }
    return canStand(p.x, p.z, p.feetY, world, p.crouch) ? p : nearest;
  }

  function reconcile(p, snapshot, world, syncJump) {
    const far = Math.hypot(snapshot.x - p.x, snapshot.z - p.z) > 2.5;
    if (!syncJump) {
      // Retain prediction, including its storey, until the jump is acknowledged.
      const target = { ...p, x: snapshot.x, z: snapshot.z };
      if (clearPath(p, target, world)) {
        p.x += (target.x - p.x) * (far ? 1 : 0.2); p.z += (target.z - p.z) * (far ? 1 : 0.2);
      }
      return;
    }
    let pose = snapshot;
    if (!far && clearPath(p, snapshot, world)) {
      const candidate = { ...p, x: p.x + (snapshot.x - p.x) * 0.2, z: p.z + (snapshot.z - p.z) * 0.2, feetY: snapshot.feetY };
      if (snapshot.grounded) candidate.feetY = supportHeight(candidate.x, candidate.z, snapshot.feetY, world);
      if (candidate.feetY !== null && clearPath(p, candidate, world) && canStand(candidate.x, candidate.z, candidate.feetY, world, p.crouch)) pose = candidate;
    }
    p.x = pose.x; p.z = pose.z; p.feetY = pose.feetY;
    p.vy = snapshot.vy; p.grounded = snapshot.grounded; p.jump2Used = snapshot.jump2Used;
  }

  const api = { RADIUS, EYE, BOOST, playerAt, jump, moveHorizontal, stepPlayer, sweepMotion, eyeHeight, reconcile,
    interpolatePose, supportHeight, canStand, spawnPoints, spawnPoint };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.Arena = api;
})();
