(function () {
  'use strict';
  const node = typeof module !== 'undefined' && module.exports;
  const config = node ? require('./game-config') : globalThis.GameConfig;
  const G = config.grapple;
  const Arena = node ? require('./arena') : globalThis.Arena;
  const dot = (a, b) => a[0]*b[0] + a[1]*b[1] + a[2]*b[2];
  const sub = (a, b) => [a[0]-b[0], a[1]-b[1], a[2]-b[2]];
  const along = (a, d, n) => [a[0]+d[0]*n, a[1]+d[1]*n, a[2]+d[2]*n];
  const unit = v => { const len = Math.hypot(...v); return len > 1e-8 ? v.map(x => x / len) : [0,0,0]; };
  const radians = degrees => degrees * Math.PI / 180;
  const eye = p => [p.x, Arena.eyeHeight(p), p.z];
  const chest = p => [p.x, Arena.eyeHeight(p) - G.chestDrop, p.z];

  function visible(world, from, to) {
    const d = sub(to, from), length = Math.hypot(...d);
    return length <= G.contactTolerance || world.raycast(from, unit(d), length) >= length - G.contactTolerance;
  }

  function acquire(world, from, direction, enemies, owner, mobile = false) {
    const dir = unit(direction);
    function trace(d) {
      const distance = world.raycast(from, d, G.maxRange + 1e-6);
      return distance <= G.maxRange ? { point: along(from, d, distance), target: null, distance } : null;
    }
    const direct = trace(dir);
    let exact = null, assisted = null, bestAngle = Math.cos(radians(G.aimAssistAngle));
    const now = Date.now();
    for (const enemy of enemies) {
      if (enemy.id === owner || !enemy.alive || enemy.sp || now < enemy.spawnUntil) continue;
      const point = chest(enemy), delta = sub(point, from), distance = Math.hypot(...delta);
      if (distance > G.maxRange || !distance) continue;
      const angle = dot(dir, delta)/distance;
      let near = Infinity;
      for (const [center, radius] of [[point,G.bodyRadius],[eye(enemy),G.headRadius]]) {
        const v = sub(center,from), t = dot(dir,v), perpendicular = dot(v,v)-t*t;
        if (t >= 0 && perpendicular <= radius*radius) near = Math.min(near,Math.max(0,t-Math.sqrt(radius*radius-perpendicular)));
      }
      if (!Number.isFinite(near) && angle < bestAngle) continue;
      if (!visible(world, from, point)) continue;
      const hit = { target: enemy.id, point, distance };
      if (near <= (direct?.distance ?? G.maxRange) && (!exact || near < exact.near)) exact = { ...hit, near };
      if (angle > bestAngle || (angle === bestAngle && (!assisted || distance < assisted.distance))) {
        assisted = hit; bestAngle = angle;
      }
    }
    if (exact || assisted) return exact || assisted;
    if (direct || !mobile) return direct;
    // A small pair of concentric rings helps a thumb catch an edge. Use real mesh hits only.
    const right = Math.hypot(dir[0], dir[2]) > 1e-6 ? unit([-dir[2], 0, dir[0]]) : [1,0,0];
    const up = [right[1]*dir[2]-right[2]*dir[1], right[2]*dir[0]-right[0]*dir[2], right[0]*dir[1]-right[1]*dir[0]];
    for (const fraction of [0.5, 1]) {
      const radius = Math.tan(radians(G.mobileSurfaceAngle * fraction));
      let best = null;
      for (let i = 0; i < 8; i++) {
        const angle = i * Math.PI / 4;
        const hit = trace(unit(along(along(dir, right, radius*Math.cos(angle)), up, radius*Math.sin(angle))));
        if (hit && (!best || hit.distance < best.distance)) best = hit;
      }
      if (best) return best;
    }
    return null;
  }

  function launch(p, hit) {
    return { phase: 'flight', point: eye(p), anchor: hit.point.slice(), target: hit.target,
      length: 0, warning: 0, taut: false, traveled: 0 };
  }

  function flight(p, world, dt) {
    const h = p.hook, delta = sub(h.anchor, h.point), distance = Math.hypot(...delta);
    const step = Math.min(distance, G.hookSpeed * dt), next = along(h.point, unit(delta), step);
    if (!visible(world, h.point, next) || h.traveled + step > G.maxRange + G.contactTolerance) return 'blocked';
    h.point = next; h.traveled += step;
    if (step < distance) return null;
    if (!visible(world, chest(p), h.anchor)) return 'blocked';
    h.phase = h.target ? 'enemy' : 'wall';
    h.length = Math.max(G.minRopeLength, Math.hypot(...sub(chest(p), h.anchor)));
    return 'attach';
  }

  function follow(p, world, enemy) {
    const h = p.hook;
    if (!h?.target) return;
    if (!enemy?.alive || enemy.id !== h.target) return 'lost';
    const point = chest(enemy);
    if (!visible(world, h.phase === 'flight' ? h.point : chest(p), point)) return 'blocked';
    h.anchor = point;
    if (h.phase === 'enemy') h.point = point.slice();
  }

  function looksAt(enemy, puller, world) {
    const from = eye(enemy), to = chest(puller), dir = unit(sub(to,from));
    const cp = Math.cos(enemy.pt || 0);
    return dot(dir, [-Math.sin(enemy.ry)*cp, Math.sin(enemy.pt || 0), -Math.cos(enemy.ry)*cp]) >=
      Math.cos(radians(G.lookAngle)) && visible(world, from, to);
  }
  function turnTo(enemy, puller, dt) {
    const [x,y,z] = sub(chest(puller),eye(enemy));
    const yaw = Math.atan2(-x,-z)-enemy.ry, dy = Math.atan2(Math.sin(yaw),Math.cos(yaw));
    const dp = Math.max(-1.5,Math.min(1.5,Math.atan2(y,Math.hypot(x,z))))-(enemy.pt || 0);
    const k = Math.min(1, radians(G.enemyTurnSpeed)*dt/(Math.hypot(dy,dp)||1));
    enemy.ry += dy*k; enemy.pt = (enemy.pt||0)+dp*k;
    return [dy*k,dp*k];
  }
  function reaction(hook, seeing, seconds) {
    if (!seeing) { hook.lookStart = null; hook.warning = 0; return false; }
    hook.lookStart ??= seconds;
    hook.warning = Math.min(1, (seconds-hook.lookStart)/G.reactionTime);
    return hook.warning >= 1-1e-6;
  }

  function cap(v) {
    const k = Math.min(1, G.maxSwingSpeed / (Math.hypot(...v) || 1));
    for (let i = 0; i < 3; i++) v[i] *= k;
    return v;
  }
  function payout(p, steps) {
    if (p.hook?.phase === 'wall') p.hook.length = Math.max(G.minRopeLength,
      Math.min(G.maxRange, p.hook.length + Math.sign(steps)*G.wheelStep));
  }
  function detach(p, boost) {
    if (p.hook && p.hook.phase !== 'flight') {
      p.coasting = true;
      const v = [p.vx, p.vy, p.vz];
      const direction = unit(Math.hypot(...v) > 1e-6 ? v : sub(p.hook.anchor, chest(p)));
      [p.vx,p.vy,p.vz] = cap(along(v, direction, boost ? G.releaseBoost : 0));
    }
    p.hook = null;
  }

  function move(p, world, dt, side, forward, yaw, pace, reel) {
    if (!(dt > 0)) return;
    const hook = p.hook?.phase !== 'flight' ? p.hook : null;
    if (!hook && !p.coasting) {
      const x = p.x, z = p.z;
      Arena.stepPlayer(p, world, dt, side, forward, yaw, pace);
      p.vx = (p.x-x)/dt; p.vz = (p.z-z)/dt;
      return;
    }
    const n = Math.max(1, Math.hypot(side,forward)), c = Math.cos(yaw), s = Math.sin(yaw);
    const wish = [(c*side-s*forward)/n, 0, (-s*side-c*forward)/n];
    const count = Math.ceil(dt/G.substep), h = dt/count, requested = p.crouch;
    const v = [p.vx,p.vy,p.vz];
    let result;
    for (let i = 0; i < count; i++) {
      p.crouch = requested;
      if (hook && !visible(world, chest(p), hook.anchor)) { result = 'blocked'; break; }
      if (!hook && p.grounded) {
        const dx = wish[0]*pace-v[0], dz = wish[2]*pace-v[2];
        const gap = Math.hypot(dx,dz), k = gap <= G.groundBrake*h ? 1 : G.groundBrake*h/gap;
        v[0] += dx*k; v[2] += dz*k;
        if (k === 1) p.coasting = false;
      } else {
        v[0] += wish[0]*G.airControlForce*h; v[2] += wish[2]*G.airControlForce*h;
      }
      v[1] -= config.gravity*h;
      let approach;
      if (hook?.phase === 'enemy') {
        const to = sub(hook.anchor, chest(p)), distance = Math.hypot(...to), direction = unit(to);
        approach = distance;
        hook.length = distance; hook.taut = true;
        // Set the closing component only. Existing tangential momentum and steering survive.
        const add = Math.max(0, G.enemyPullSpeed-dot(v,direction));
        for (let k=0;k<3;k++) v[k] += add*direction[k];
        if (distance < G.takedownRange) { cap(v); break; }
      }
      cap(v);
      Arena.sweepMotion(p, world, v.map(x=>x*h), v);
      if (!hook || !p.hook) continue;
      if (hook.phase === 'enemy') {
        // A cable may fit through a slit the player's capsule cannot traverse.
        if (Math.hypot(...sub(hook.anchor,chest(p))) >= approach - 1e-6) { result = 'blocked'; break; }
        continue;
      }
      const offset = sub(chest(p), hook.anchor), dist = Math.hypot(...offset);
      const old = hook.length;
      if (reel) hook.length = Math.max(G.minRopeLength, old-G.reelSpeed*h);
      hook.reeling = old > hook.length;
      hook.taut = dist > hook.length;
      if (hook.taut) {
        const radial = unit(offset), excess = dist-hook.length;
        Arena.sweepMotion(p, world, radial.map(x=>-x*excess), v);
        if (Math.hypot(...sub(chest(p),hook.anchor)) > hook.length+G.contactTolerance) { result='blocked'; break; }
        const outward = dot(v,radial), maxRadial = (hook.length-old)/h;
        if (outward > maxRadial) for (let k=0;k<3;k++) v[k] -= (outward-maxRadial)*radial[k];
        cap(v);
      }
    }
    [p.vx,p.vy,p.vz] = v;
    return result;
  }

  function tapInput() {
    let previous = -Infinity, locked = -Infinity;
    return {
      reset() { previous = locked = -Infinity; },
      tap(seconds, active) {
        if (seconds < locked) return null;
        if (active || seconds - previous <= G.doubleTapWindow) {
          previous = -Infinity; locked = seconds + G.inputLock;
          return active ? 'release' : 'fire';
        }
        previous = seconds;
        return 'jump';
      }
    };
  }

  const api = { tapInput, eye, chest, visible, acquire, launch, flight, follow, move, payout, detach, looksAt, turnTo, reaction };
  if (node) module.exports = api; else globalThis.Grapple = api;
})();
