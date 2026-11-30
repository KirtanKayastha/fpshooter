(function () {
  'use strict';
  const HALF = 30;
  const MOVE_LIMIT = HALF - 1.2;
  const RADIUS = 0.55;
  const EYE = 1.7;
  const SPEED = 14;
  const BOOST = 1.35;
  const GRAVITY = 30;
  const JUMP_SPEED = 9.5;
  const EPS = 1e-7;

  // Boxes are [center x, center z, width, depth, height] from the floor up.
  const MAP_LAYOUTS = {
    1: [
      [0, 0, 6, 6, 1.1],
      [-10, -10, 2.4, 2.4, 2.2],
      [10, -10, 2.4, 2.4, 2.2],
      [-10, 10, 2.4, 2.4, 2.2],
      [10, 10, 2.4, 2.4, 2.2],
      [0, -14, 8, 1.2, 2.4],
      [0, 14, 8, 1.2, 2.4],
      [-19, 0, 1.2, 9, 2.4],
      [19, 0, 1.2, 9, 2.4],
      [-14, -20, 2, 2, 1.1],
      [14, -20, 2, 2, 1.1],
      [-14, 20, 2, 2, 1.1],
      [14, 20, 2, 2, 1.1]
    ],
    2: [
      [0, 0, 3, 3, 4],
      [-12, -6, 5, 1.2, 2.4],
      [12, 6, 5, 1.2, 2.4],
      [-6, 12, 1.2, 5, 2.4],
      [6, -12, 1.2, 5, 2.4],
      [-16, -16, 3, 3, 1.1],
      [16, -16, 3, 3, 1.1],
      [-16, 16, 3, 3, 1.1],
      [16, 16, 3, 3, 1.1],
      [-20, 0, 1.2, 8, 2.2],
      [20, 0, 1.2, 8, 2.2],
      [0, -20, 10, 1.2, 2.2],
      [0, 20, 10, 1.2, 2.2]
    ]
  };

  function groundHeight(x, z, props) {
    let height = 0;
    for (const [cx, cz, w, d, h] of props) {
      if (Math.abs(x - cx) < w / 2 + RADIUS - EPS && Math.abs(z - cz) < d / 2 + RADIUS - EPS) {
        height = Math.max(height, h);
      }
    }
    return height;
  }

  function spawnPoint(props) {
    const limit = HALF - 4;
    const coord = () => Math.round((Math.random() * 2 - 1) * limit * 100) / 100;
    for (let i = 0; i < 32; i++) {
      const x = coord(), z = coord();
      if (!groundHeight(x, z, props)) return { x, z };
    }
    // Still choose an open spot if repeated random samples all land in cover.
    for (let x = -limit; x <= limit; x++) {
      for (let z = -limit; z <= limit; z++) {
        if (!groundHeight(x, z, props)) return { x, z };
      }
    }
    throw new Error('Map has no open spawn point');
  }

  function playerAt(x, z) {
    return { x, z, feetY: 0, vy: 0, grounded: true, jump2Used: false };
  }

  function jump(p, doubleJump) {
    if (!p.grounded && (!doubleJump || p.jump2Used)) return false;
    p.jump2Used = !p.grounded;
    p.vy = JUMP_SPEED * (p.jump2Used ? 2 : 1);
    p.grounded = false;
    return true;
  }

  // Sweep each axis against the near face, rather than testing only the endpoint.
  // The unblocked component is preserved, so contact slides along the wall.
  function sweep(pos, cross, delta, axis, feetY, props) {
    if (!delta) return pos;
    let end = Math.max(-MOVE_LIMIT, Math.min(MOVE_LIMIT, pos + delta));
    for (const b of props) {
      if (feetY >= b[4] - EPS || Math.abs(cross - b[1 - axis]) >= b[3 - axis] / 2 + RADIUS - EPS) continue;
      const half = b[2 + axis] / 2 + RADIUS;
      if (delta > 0 && pos <= b[axis] - half + EPS) end = Math.min(end, b[axis] - half);
      if (delta < 0 && pos >= b[axis] + half - EPS) end = Math.max(end, b[axis] + half);
    }
    return end;
  }

  function moveHorizontal(p, dx, dz, props) {
    p.x = sweep(p.x, p.z, dx, 0, p.feetY, props);
    p.z = sweep(p.z, p.x, dz, 1, p.feetY, props);
  }

  function stepPlayer(p, props, dt, side, forward, yaw, speedScale) {
    if (dt <= 0) return;
    const speed = SPEED * speedScale / (Math.hypot(side, forward) || 1);
    const dx = (Math.cos(yaw) * side - Math.sin(yaw) * forward) * speed;
    const dz = (-Math.sin(yaw) * side - Math.cos(yaw) * forward) * speed;
    const steps = Math.ceil(dt * 60), h = dt / steps;
    for (let i = 0; i < steps; i++) {
      moveHorizontal(p, dx * h, dz * h, props);
      const floor = groundHeight(p.x, p.z, props);
      p.feetY += p.vy * h - GRAVITY * h * h / 2;
      p.vy -= GRAVITY * h;
      p.grounded = p.feetY <= floor;
      if (p.grounded) {
        p.feetY = floor;
        p.vy = 0;
        p.jump2Used = false;
      }
    }
  }

  function eyeHeight(p, crouch) {
    return p.feetY + EYE - 0.62 * crouch;
  }

  function reconcile(p, snapshot, props, syncJump) {
    const dx = snapshot.x - p.x, dz = snapshot.z - p.z;
    const x = p.x + dx * 0.2, z = p.z + dz * 0.2;
    moveHorizontal(p, dx * 0.2, dz * 0.2, props);
    // Never blend through cover. If the paths disagree, use the valid server pose.
    if (Math.hypot(dx, dz) > 2.5 || Math.abs(p.x - x) > EPS || Math.abs(p.z - z) > EPS ||
        (syncJump && groundHeight(p.x, p.z, props) > snapshot.feetY + EPS)) {
      p.x = snapshot.x;
      p.z = snapshot.z;
    }
    if (syncJump) {
      p.feetY = snapshot.feetY;
      p.vy = snapshot.vy;
      p.grounded = snapshot.grounded;
      p.jump2Used = snapshot.jump2Used;
    } else {
      p.feetY = Math.max(p.feetY, groundHeight(p.x, p.z, props));
    }
  }

  const api = { HALF, MOVE_LIMIT, RADIUS, EYE, BOOST, MAP_LAYOUTS, groundHeight, spawnPoint,
    playerAt, jump, moveHorizontal, stepPlayer, eyeHeight, reconcile };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.Arena = api;
})();
