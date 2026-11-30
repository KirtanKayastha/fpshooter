import { Euler, Ray, Sphere, Vector3 } from 'three';

export function createViewInput(camera) {
  const angles = new Euler(0, 0, 0, 'YXZ');
  const ray = new Ray(), sphere = new Sphere(), hit = new Vector3();
  const origin = [], direction = [];

  // Keep the desktop pointer-lock gain and axis order, regardless of the delta source.
  function look(dx, dy, gain = 1, pitchLimit = Math.PI / 2) {
    angles.setFromQuaternion(camera.quaternion);
    angles.y -= dx * 0.002 * gain;
    angles.x = Math.max(-pitchLimit, Math.min(pitchLimit, angles.x - dy * 0.002 * gain));
    camera.quaternion.setFromEuler(angles);
  }

  function distance(x, y, z, radius) {
    sphere.center.set(x, y, z); sphere.radius = radius;
    return ray.intersectSphere(sphere, hit) ? hit.distanceTo(ray.origin) : Infinity;
  }

  // Sensitivity friction only: never rotate towards a target or change the shot ray.
  function overOpponent(remotes, world, smokes, config) {
    camera.getWorldPosition(ray.origin);
    camera.getWorldDirection(ray.direction);
    let nearest = Infinity;
    for (const actor of remotes.values()) {
      const pose = actor.buffer.at(-1);
      if (actor.dead || !actor.group.visible || !pose) continue;
      const { x, y, z } = actor.group.position;
      const eye = y + config.eyeHeight - pose.crouch * config.crouchDrop;
      nearest = Math.min(nearest, distance(x, eye, z, 0.22), distance(x, eye - 0.54, z, 0.37));
    }
    if (!Number.isFinite(nearest)) return false;
    for (const smoke of smokes) {
      const { x, y, z } = smoke.group.position;
      if (distance(x, y + 1.2, z, 2.3) <= nearest || ray.origin.distanceToSquared(sphere.center) < sphere.radius ** 2) return false;
    }
    return world.raycast(ray.origin.toArray(origin), ray.direction.toArray(direction), nearest) >= nearest;
  }
  return { look, overOpponent };
}
