'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const Grapple = require('../public/js/grapple');
const config = require('../public/js/game-config');
const Arena = require('../public/js/arena');
const loadArenaWorld = require('../server/arena-world');
const { startServer, connect } = require('../test-support/live-server');
let world;
test.before(async () => { world = await loadArenaWorld(); });

test('A: the first tap jumps immediately; fast taps hook/release once; late taps still jump', {timeout:5000}, async t => {
  const input = Grapple.tapInput();
  assert.equal(input.tap(0, false), 'jump');
  assert.equal(input.tap(.20, false), 'fire');
  assert.equal(input.tap(.25, true), null);
  assert.equal(input.tap(.36, true), 'release');
  assert.equal(input.tap(.44, false), null);
  assert.equal(input.tap(.6, false), 'jump');
  assert.equal(input.tap(1, false), 'jump');
  const host = await startServer(t, [[-9.81, -5.9, 0]]);
  const client = connect(t, host), { id } = await client.next('init');
  client.send({ type: 'jump', seq: 1 });
  for (;;) {
    const p = (await client.next('snapshot')).players.find(p => p.id === id);
    if (p.jumpAck) { assert.ok(!p.grounded && p.vy > 0); break; }
  }
  client.send({ type: 'grapple', action: 'fire', dir: [0, 1, 0] });
  assert.equal((await client.next('hook')).id, id);
});

test('B: a live hook flies to the authored column; aiming into open sky misses', { timeout: 4000 }, async t => {
  const client = connect(t, await startServer(t, [[-.24,-17.76,0]]));
  await client.next('init');
  client.send({ type:'grapple', action:'fire', dir:[0,0,1] });
  const fire = await client.next('hook');
  assert.equal(fire.event,'fire'); assert.equal(fire.hook.phase,'flight');
  assert.ok(Math.abs(fire.hook.anchor[2] + 12.90) < .002);
  const attach = await client.next('hook'); assert.equal(attach.event,'attach');
  assert.equal(attach.hook.phase,'wall'); assert.ok(attach.hook.length > 4.8);
  const p = Arena.playerAt(-.24,-17.76);
  const target = Grapple.acquire(world,Grapple.eye(p),[0,0,1],[],null);
  p.hook = Grapple.launch(p,target);
  assert.equal(Grapple.flight(p,world,.01),null);
  assert.ok(Math.abs(p.hook.point[2]+16.56)<.001);
  assert.equal(Grapple.acquire(world,Grapple.eye(p),[0,1,0],[],null),null);
});

test('C: live reel, wheel payout and boosted release keep momentum through the next tick', {timeout:5000}, async t => {
  const c = connect(t,await startServer(t,[[-.24,-17.76,0]])); await c.next('init');
  c.send({type:'grapple',action:'fire',dir:[0,0,1]}); await c.next('hook');
  const attached = await c.next('hook'), len = attached.hook.length;
  c.send({type:'grapple',action:'payout',steps:1});
  let p;
  do { p=(await c.next('snapshot')).players[0]; } while (!p.hook || p.hook.length <= len);
  c.send({type:'input',reel:true});
  do { p=(await c.next('snapshot')).players[0]; } while (p.hook && p.hook.length >= len-.3);
  assert.ok(p.hook.reeling && p.vz > 0 && p.z > -17.76);
  c.send({type:'grapple',action:'release'});
  const out=await c.next('hook'); assert.equal(out.event,'release'); assert.ok(out.velocity[2]>0 && out.coasting);
  c.send({type:'grapple',action:'fire',dir:[0,0,1]}); assert.equal((await c.next('hook')).event,'unavailable');
});

test('C: swing constraints keep tangent speed, never push on slack, and sweep fast release into solid cover', () => {
  const air = new (require('../public/js/mesh-world'))([[[-30,-10,-30],[-30,-10,30],[30,-10,30]], [[-30,-10,-30],[30,-10,30],[30,-10,-30]]]);
  const p = Arena.playerAt(0,3,3); p.grounded=false; p.vx=8; p.vz=9;
  p.hook={phase:'wall',anchor:[0,Grapple.chest(p)[1],0],length:3};
  Grapple.move(p,air,1/60,0,0,0,0,false);
  const offset=Grapple.chest(p).map((x,i)=>x-p.hook.anchor[i]);
  assert.ok(Math.hypot(...offset)<=3.00001 && p.vx>7 && p.hook.taut);
  assert.ok(offset[0]*p.vx + offset[1]*p.vy + offset[2]*p.vz < .0001);
  p.hook.length=12; p.vx=p.vz=0; Grapple.move(p,air,1/60,0,0,0,0,false);
  assert.equal(p.hook.taut,false); assert.equal(p.vz,0);
  const q=Arena.playerAt(-.24,-17.76); q.coasting=true; q.vz=100;
  Grapple.move(q,world,.25,0,0,0,4.5,false);
  assert.ok(q.z <= -13.22 && Arena.canStand(q.x,q.z,q.feetY,world));
});

const A = [-7.85,-21.65,0], B = [-9.81,3.94,0]; // surveyed 25.66 m clear lane
async function opponents(t) {
  const host=await startServer(t,[A,B],0), a=connect(t,host), ai=await a.next('init');
  const b=connect(t,host), bi=await b.next('init');
  b.send({type:'shoot',slot:1,dir:[0,1,0]}); await b.next('shot'); // end spawn protection
  const d=[B[0]-A[0],-config.grapple.chestDrop,B[1]-A[1]], dir=d.map(x=>x/Math.hypot(...d));
  return {a,b,ai,bi,dir};
}
test('D: a hook tracks one moving chest in live snapshots; neither cone nor hitboxes bypass cover', {timeout:5000}, async t=>{
  const {a,b,ai,bi,dir}=await opponents(t);
  a.send({type:'grapple',action:'fire',dir}); const fire=await a.next('hook');
  assert.equal(fire.hook.target,bi.id);
  const attached=await a.next('hook'); assert.equal(attached.hook.phase,'enemy');
  b.send({type:'input',keys:{a:true}});
  for (;;) {
    const list=(await a.next('snapshot')).players, me=list.find(p=>p.id===ai.id), them=list.find(p=>p.id===bi.id);
    if (Math.abs(them.x-B[0]) < .12) continue;
    assert.ok(Math.abs(me.hook.anchor[0]-them.x)<.011); assert.equal(me.hook.target,bi.id); break;
  }
  const blocked={...Arena.playerAt(0,18),alive:true,id:'x'};
  const fake={raycast:(_o,_d,limit)=>Math.min(2,limit)};
  assert.equal(Grapple.acquire(fake,[0,1.65,0],[0,0,1],[blocked],'me').target,null);
});

test('E: pull from behind permits gunfire and awards one normal kill plus a separate bonus', {timeout:5000}, async t=>{
  const {a,b,ai,bi,dir}=await opponents(t);
  b.send({type:'input',ry:Math.atan2(-dir[0],-dir[2]),keys:{}});
  a.send({type:'grapple',action:'fire',dir}); await a.next('hook');
  assert.equal((await a.next('hook')).hook.phase,'enemy');
  a.send({type:'shoot',slot:1,dir:[0,1,0]}); assert.equal((await a.next('shot')).by,ai.id);
  let pull=false, carry=false;
  for (;;) {
    const m=await a.next();
    if(m.type==='snapshot') {const p=m.players.find(p=>p.id===ai.id);pull ||= p.speed>25 && p.hook?.target===bi.id;}
    if(m.type==='hook'&&m.event==='takedown') carry=m.coasting && Math.hypot(...m.velocity)>20;
    if(m.type==='death'){assert.equal(m.method,'grapple');assert.equal(m.victim,bi.id);break;}
  }
  const board=(await a.next('snapshot')).board.find(p=>p.id===ai.id);
  assert.ok(pull&&carry);assert.equal(board.k,1);assert.equal(board.bonus,config.grapple.bonusPoints);
});

test('F: a facing target warns before snapping the rope; losing sight resets the entire timer', {timeout:5000}, async t=>{
  const {a,ai,dir}=await opponents(t);
  a.send({type:'grapple',action:'fire',dir}); await a.next('hook'); await a.next('hook');
  let warnings=[];
  for(;;){const m=await a.next();
    if(m.type==='snapshot'){const w=m.players.find(p=>p.id===ai.id).hook?.warning;if(w>0)warnings.push(w);}
    if(m.type==='hook'&&m.event==='broken'){assert.ok(m.coasting && Math.hypot(...m.velocity)>20);break;}
    assert.notEqual(m.type,'death');
  }
  assert.ok(warnings.length>=2 && warnings.at(-1)>warnings[0]);
  const h={}; assert.equal(Grapple.reaction(h,true,0),false);
  assert.equal(Grapple.reaction(h,true,.25),false); assert.equal(Grapple.reaction(h,false,.27),false);
  assert.equal(h.warning,0); assert.equal(Grapple.reaction(h,true,.3),false);
  assert.equal(Grapple.reaction(h,true,.59),false); assert.equal(Grapple.reaction(h,true,.61),true);
  const e={...Arena.playerAt(0,0),pt:0,ry:0}, p=Arena.playerAt(0,-8);
  assert.equal(Grapple.looksAt(e,p,{raycast:()=>1}),false);
});

test('only eligible visible enemies snap; a phone can catch the real edge of a surface on a near miss',()=>{
  const MeshWorld=require('../public/js/mesh-world'), g=config.grapple;
  const face=new MeshWorld([[[.24,0,-10],[.56,3,-10],[.56,0,-10]],[[.24,0,-10],[.24,3,-10],[.56,3,-10]]]);
  const origin=[0,1.65,0], dir=[0,0,-1];
  assert.equal(Grapple.acquire(face,origin,dir,[],'p',false),null);
  const surface=Grapple.acquire(face,origin,dir,[],'p',true);
  assert.ok(surface && surface.point[0]>=.24 && surface.point[0]<=.56 && Math.abs(surface.point[2]+10)<1e-5);
  const sky={raycast:(_o,_d,r)=>r}, actor=(id,x,z)=>({...Arena.playerAt(x,z),id,alive:true});
  const target=actor('valid',1.2,-20), bystander=actor('bystander',3,-20);
  assert.equal(Grapple.acquire(sky,origin,dir,[bystander,{...target,sp:true},actor('far',0,-g.maxRange-2)],'p'),null);
  assert.equal(Grapple.acquire(sky,origin,dir,[bystander,target],'p').target,'valid');
  const p=actor('p',0,0); p.hook={phase:'enemy',target:'valid',anchor:[1,1,-20]};
  assert.equal(Grapple.follow(p,{raycast:()=>2},target),'blocked');
  p.hook={phase:'wall',anchor:[0,1,-20],length:20};
  assert.equal(Grapple.move(p,{raycast:()=>2},1/30,0,0,0,4.5,false),'blocked');
});

test('shooting a hooked enemy ends the cable, preserves velocity and does not double-credit a takedown', {timeout:5000}, async t=>{
  const {a,b,ai,bi,dir}=await opponents(t);
  b.send({type:'input',ry:Math.atan2(-dir[0],-dir[2]),keys:{}});
  a.send({type:'grapple',action:'fire',dir}); await a.next('hook'); await a.next('hook');
  b.send({type:'shoot',slot:1,dir}); // This target faces away and cannot shoot yet.
  a.send({type:'shoot',slot:2,dir});
  let lost=false;
  for(;;){const m=await a.next();
    if(m.type==='shot')assert.equal(m.by,ai.id);
    if(m.type==='hook')lost=m.event==='lost'&&m.coasting;
    if(m.type==='death'){assert.equal(m.victim,bi.id);assert.equal(m.method,undefined);break;}
  }
  assert.ok(lost);const snap=await a.next('snapshot');
  assert.equal(snap.board.find(p=>p.id===ai.id).bonus,0);
  assert.ok(!snap.players.find(p=>p.id===ai.id).hook);
});

test('a facing live bot breaks its tether and actually fires at the grappler', {timeout:10000}, async t=>{
  // This 24 m lane stays open whether the bot's clock-driven strafe is on or off.
  const c=connect(t,await startServer(t,[[-9.5,10,0],[-9,-14,0]],0),{bots:1,diff:'hard'});const {id}=await c.next('init');
  let bot,me;
  do {const list=(await c.next('snapshot')).players;bot=list.find(p=>p.id.startsWith('b'));me=list.find(p=>p.id===id);}while(bot.sp);
  c.send({type:'grapple',action:'fire',dir:[bot.x-me.x,bot.y-config.grapple.chestDrop-me.y,bot.z-me.z]});
  const fire=await c.next('hook');assert.equal(fire.event,'fire');assert.equal(fire.hook.target,bot.id);
  assert.equal((await c.next('hook')).event,'attach');
  assert.equal((await c.next('hook')).event,'broken');
  for(;;){const m=await c.next();
    if(m.type==='shot'&&m.by===bot.id) break;
    assert.ok(!(m.type==='death'&&m.victim===bot.id));
  }
});
