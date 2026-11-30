'use strict';

const assert = require('node:assert/strict');
const { stat } = require('node:fs/promises');
const path = require('node:path');
const test = require('node:test');
const Arena = require('../public/js/arena');
const Grapple = require('../public/js/grapple');
const maps = require('../public/js/maps');
const MeshWorld = require('../public/js/mesh-world');

const map = maps.get('stadium');
const file = path.join(__dirname, '../public', map.collider);
let scene, world;
test.before(async () => {
  const { loadModelFile } = await import('../server/model-loader.mjs');
  ({ scene } = await loadModelFile(file));
  world = MeshWorld.fromScene(scene);
  world.spawnPoints = map.spawns;
});

function near(value, expected, tolerance = .015) {
  assert.ok(Number.isFinite(value) && Math.abs(value - expected) <= tolerance,
    `expected ${value} within ${tolerance} m of ${expected}`);
}

function stand([x, y, z]) {
  const feet = Arena.supportHeight(x, z, y, world);
  near(feet, y, .12);
  assert.ok(Arena.canStand(x, z, feet, world), `blocked standing capsule at ${[x,y,z]}`);
  return Arena.playerAt(x, z, feet);
}

test('the shipped collider is a compact, indexed, metre-scale triangle scene', async () => {
  assert.notEqual(map.collider, map.model);
  assert.ok((await stat(file)).size < 384 * 1024);
  const { Vector3 } = await import('three');
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  let triangles = 0;
  scene.traverse(obj => {
    if (!obj.isMesh) return;
    const { index, attributes } = obj.geometry;
    assert.ok(index && attributes.position && !attributes.uv && !obj.material.map);
    assert.equal(index.count % 3, 0);
    for (let i = 0; i < index.count; i += 3) {
      a.fromBufferAttribute(attributes.position,index.getX(i));
      b.fromBufferAttribute(attributes.position,index.getX(i+1)).sub(a);
      c.fromBufferAttribute(attributes.position,index.getX(i+2)).sub(a);
      assert.ok(b.cross(c).lengthSq() > 1e-20, `invalid triangle in ${obj.name}`);
    }
    triangles += index.count / 3;
  });
  assert.ok(triangles > 0 && triangles < 24000, `${triangles} collision triangles`);
  const pitch = scene.getObjectByName('Trawa_03_1_pitch').geometry.boundingBox;
  near(pitch.max.x-pitch.min.x, 68.3); near(pitch.max.z-pitch.min.z, 105.6);
  const apron = scene.getObjectByName('Trawa_03_1_apron').geometry.boundingBox;
  near(apron.max.x, 42.6); near(apron.min.z, -62.1);
});

test('registered spawns have standing room and every waypoint link admits a grounded capsule in both directions', () => {
  const spawns = Arena.spawnPoints(world);
  assert.ok(spawns.length && spawns.length === map.spawns.length);
  for (const [i, { x, feetY, z }] of spawns.entries()) {
    const [X,Y,Z] = map.spawns[i];
    near(x,X); near(feetY,Y,.12); near(z,Z);
    stand([x,feetY,z]);
  }
  assert.ok(map.links.length && map.waypoints.length);
  for (const waypoint of map.waypoints) stand(waypoint);
  for (const [a,b] of map.links) for (const [from,to] of [[a,b],[b,a]]) {
    const p = stand(map.waypoints[from]), [x,y,z] = map.waypoints[to];
    Arena.moveHorizontal(p, x-p.x, z-p.z, world);
    near(p.x,x); near(p.z,z); near(p.feetY,y,.12);
    assert.ok(p.grounded, `unsupported link ${from} -> ${to}`);
  }
});

test('touchline boards, front walls and the two open east field tunnels are distinct', () => {
  for (const s of [-1,1]) {
    near(world.raycast([0,.65,s*44],[s,0,0],80), 37.3, .12);
    near(world.raycast([s*40,.7,23],[s,0,0],10), 2.6);
    near(world.raycast([10,.65,s*40],[0,0,s],40), 15.94, .06);
    const p = stand([27,0,s*42]);
    const route = [[31,0,s*54],[39,0,s*55.5],[56,.2705,s*55.5],[61,.4295,s*55.5],[69,.6841,s*55.5]];
    for (const [x,y,z] of route) {
      Arena.moveHorizontal(p,x-p.x,z-p.z,world);
      near(p.x,x); near(p.z,z); near(p.feetY,y); assert.ok(p.grounded);
    }
    near(p.x,69); near(p.z,s*55.5); near(p.feetY,.6841);
    assert.ok(p.grounded && !p.crouch);
    near(p.feetY+.1+world.raycast([p.x,p.feetY+.1,p.z],[0,1,0],10), 5.28);
  }
  near(world.raycast([36,.65,0],[1,0,0],20), 9.9); // No ad across the east centre recess.
});

test('lower and upper spectator aisles can be walked uphill and downhill without a jump', () => {
  for (const [x,y,run,top] of [[-42.85,1.3,11,5.48],[-58.9,8.55,21,19.2]]) {
    const p = stand([x,y,13]), start = p.feetY;
    Arena.stepPlayer(p,world,run/4.5,-1,0,0);
    near(p.x,x-run); near(p.feetY,top); assert.ok(p.grounded);
    Arena.stepPlayer(p,world,run/4.5,1,0,0);
    near(p.x,x); near(p.feetY,start); assert.ok(p.grounded);
  }
});

test('one normal jump from the apron reaches the lower aisle and concourse', () => {
  const p = stand([-41.9,0,13]);
  assert.ok(Arena.jump(p,false));
  Arena.stepPlayer(p,world,3.1,-1,0,0);
  assert.ok(p.x < -54 && p.grounded);
  near(p.feetY,5.48);
});

test('the concourses and rear landings retain distinct standing floors around the rounded corners', () => {
  for (const pos of [[-56,5.48,-20],[56,5.48,20],[72,11.6,-19.5],[-72,11.6,19.5],
    [80,19.2,20],[-80,19.2,-20]]) stand(pos);
  for (const sx of [-1,1]) for (const sz of [-1,1]) {
    const x = sx*(39 + 41*Math.SQRT1_2), z = sz*(58.5 + 41*Math.SQRT1_2);
    for (const y of [5.48,11.6,19.2]) stand([x,y,z]);
    assert.equal(world.raycast([sx*85,30,sz*104],[0,-1,0],4),4,
      'no rectangular roof panel across an outside corner');
  }
  near(world.raycast([79.3,21,19.5],[0,-1,0],5), 21-19.56, .04);
});

test('both goal mouths admit a player but their posts, crossbars and net backs stop rays', () => {
  for (const s of [-1,1]) {
    for (const x of [-3.72,3.72]) {
      const p = stand([x,0,s*40]), eye = [x,Arena.eyeHeight(p),p.z];
      const post = Grapple.acquire(world,eye,[0,0,s],[]);
      assert.ok(post); near(s*post.point[2],52.87,.08);
      p.hook = Grapple.launch(p,post);
      assert.equal(Grapple.flight(p,world,1),'attach');
    }
    const bar = Grapple.acquire(world,[0,2.73,s*40],[0,0,s],[]);
    assert.ok(bar); near(s*bar.point[2],52.87,.08);
    const net = Grapple.acquire(world,[0,1.65,s*50],[0,0,s],[]);
    assert.ok(net); near(s*net.point[2],54.38,.15);
    const p = stand([0,0,s*51]);
    Arena.moveHorizontal(p,0,s*5,world);
    assert.ok(s*p.z > 53.5 && s*p.z < 54.38, `goal mouth or back misplaced at ${p.z}`);
    near(p.feetY,0);
  }
});

test('roof attachment works from the concourse, with clear sky through the centre', () => {
  assert.equal(Grapple.acquire(world,[0,1.65,0],[0,1,0],[]),null);
  for (const s of [-1,1]) {
    const p = stand([s*54,5.48,20.37]), eye = [p.x,Arena.eyeHeight(p),p.z];
    const shell = Grapple.acquire(world,eye,[0,1,0],[]);
    assert.ok(shell); near(shell.point[1],26.48,.12);
    p.hook = Grapple.launch(p,shell);
    assert.equal(Grapple.flight(p,world,1),'attach');
    assert.equal(world.raycast([0,20,s*60],[0,1,0],30),30);
    near(20+world.raycast([0,20,s*70.5],[0,1,0],30),25.8,.15);
    near(25+world.raycast([s*89,25,0],[0,1,0],5),27.65,.2);
  }
});

test('each east dugout is a crouch-accessible shelter, not a solid block', () => {
  for (const s of [-1,1]) {
    const z = s*12.5, p = stand([37.5,0,z]);
    p.crouch = 1;
    Arena.moveHorizontal(p,2.5,0,world);
    near(p.x,40); near(p.feetY,0);
    assert.ok(Arena.canStand(40,z,0,world,1));
    assert.equal(Arena.canStand(40,z,0,world),false);
    near(1+world.raycast([40,1,z],[0,1,0],5),1.625,.06);
    assert.ok(world.raycast([40,.8,z],[1,0,0],4) < 1.5);
    stand([41.98,0,z]); // The standing lane behind the shelter stays open.
  }
});

test('outside containment catches fast sweeps and lets a player walk back to grade without going under the pitch', () => {
  near(world.raycast([92,1,112],[0,-1,0],12),3);
  const p = stand([93.64,-2,20]);
  Arena.moveHorizontal(p,-5.64,0,world);
  near(p.x,88); near(p.feetY,0); assert.ok(p.grounded);
  for (const [x,z,dx,dz] of [[92,0,10,0],[-92,0,-10,0],[0,112,0,10],[0,-112,0,-10]]) {
    const hit = world.sweepCapsule([x,35,z],[dx,0,dz],Arena.RADIUS,1);
    assert.ok(hit); near(hit.time*10,2-Arena.RADIUS);
  }
  assert.equal(world.raycast([0,29,0],[0,1,0],100),100);
});
