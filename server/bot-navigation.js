'use strict';

const Arena = require('../public/js/arena');
const Grapple = require('../public/js/grapple');
const { radius, height, stepHeight } = require('../public/js/game-config');
const graphs = new WeakMap();
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const feet = p => [p.x, p.feetY, p.z];

function walkable(a, b, world) {
  const delta = b.map((n, i) => n - a[i]);
  const length = Math.hypot(delta[0], delta[2]);
  if (Math.abs(delta[1]) > length + stepHeight) return false;
  // Leave room for a normal step, but not for walking through cover or across a gap.
  const hit = world.sweepCapsule([a[0], a[1] + radius + stepHeight, a[2]], delta, radius, height - 2 * radius - stepHeight);
  if (hit && hit.time < 0.999) return false;
  const steps = Math.ceil(length / 2);
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    if (Arena.supportHeight(a[0] + delta[0] * t, a[2] + delta[2] * t, a[1] + delta[1] * t, world) === null) return false;
  }
  return true;
}

function nearest(pos, points, world) {
  const order = points.map((point, i) => [distance(pos, point), i]).sort((a, b) => a[0] - b[0]);
  for (const [, i] of order) if (walkable(pos, points[i], world)) return i;
  return -1;
}

function route(graph, from, to) {
  const previous = new Map([[from, -1]]), queue = [from];
  for (let i = 0; i < queue.length; i++) {
    const node = queue[i];
    if (node === to) {
      const path = [];
      for (let j = to; j !== -1; j = previous.get(j)) path.push(j);
      return path.reverse();
    }
    for (const next of graph[node]) if (!previous.has(next)) { previous.set(next, node); queue.push(next); }
  }
  return [];
}

module.exports = function nextWaypoint(bot, target, map, world, now) {
  if (!map.links.length) return null; // The original arena keeps its direct chase behaviour.
  const points = map.waypoints;
  let graph = graphs.get(map);
  if (!graph) {
    graph = points.map(() => []);
    for (const [a, b] of map.links) { graph[a].push(b); graph[b].push(a); }
    graphs.set(map, graph);
  }
  const nav = bot.nav ??= { path: [], last: -1, previous: -1, checkAt: 0 };
  const pos = feet(bot);
  if (nav.target !== target?.id || now >= nav.checkAt) {
    nav.target = target?.id;
    nav.checkAt = now + 400;
    nav.direct = target && Grapple.visible(world, Grapple.eye(bot), Grapple.chest(target)) && walkable(pos, feet(target), world);
    const goal = target && !nav.direct ? nearest(feet(target), points, world) : -1;
    if (nav.direct || goal !== nav.goal) nav.path.length = 0;
    nav.goal = goal;
  }
  if (nav.direct) return null;
  if (!nav.path.length) {
    const start = nearest(pos, points, world);
    if (start < 0) return null;
    if (nav.goal >= 0 && nav.goal !== start) nav.path = route(graph, start, nav.goal);
    if (!nav.path.length) {
      const neighbours = graph[start];
      const forward = neighbours.filter(i => i !== (nav.last === start ? nav.previous : nav.last));
      const choices = forward.length ? forward : neighbours;
      if (!choices.length) return null;
      nav.path = [start, choices[Math.floor(Math.random() * choices.length)]];
    }
  }
  while (nav.path.length && distance(pos, points[nav.path[0]]) < 0.4) {
    const reached = nav.path.shift();
    if (reached !== nav.last) { nav.previous = nav.last; nav.last = reached; }
  }
  return nav.path.length ? points[nav.path[0]] : null;
};
