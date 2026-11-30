import * as THREE from 'three';

export function createGrappleFX(scene, cfg) {
  const ropes = new Map(), rod = new THREE.CylinderGeometry(0.5,0.5,1,5,1,true);
  const tip = new THREE.OctahedronGeometry(1), axis = new THREE.Vector3(0,1,0);
  const start = new THREE.Vector3(), end = new THREE.Vector3(), anchor = new THREE.Vector3();
  const prev = new THREE.Vector3(), next = new THREE.Vector3(), dir = new THREE.Vector3();
  const transform = new THREE.Object3D(), warning = new THREE.Color(cfg.warningColor);
  let motor = null;

  function remove(id) {
    const r = ropes.get(id);
    if (!r) return;
    r.group.removeFromParent(); r.cable.dispose(); r.material.dispose(); ropes.delete(id);
  }
  function set(id, hook, at) {
    if (!hook) { remove(id); return; }
    let r = ropes.get(id);
    if (!r) {
      const group = new THREE.Group(), material = new THREE.MeshBasicMaterial({ toneMapped: false });
      const cable = new THREE.InstancedMesh(rod,material,cfg.ropeSegments), head = new THREE.Mesh(tip,material);
      cable.instanceMatrix.setUsage(THREE.DynamicDrawUsage); cable.frustumCulled = false;
      head.scale.setScalar(cfg.ropeThickness*2.5);
      group.name = 'Grapple:'+id; group.add(cable,head); scene.add(group);
      ropes.set(id, r = {group,material,cable,head});
    }
    r.hook = hook; r.at = at;
  }
  function draw(now, hand, chest) {
    for (const [id,r] of ropes) {
      const h = r.hook;
      r.group.visible = hand(id,start);
      if (!r.group.visible) continue;
      anchor.fromArray(h.anchor);
      if (h.target) chest(h.target,anchor);
      if (h.phase === 'flight') {
        end.fromArray(h.point); dir.subVectors(anchor,end);
        end.addScaledVector(dir, Math.min(1,(now-r.at)*.001*cfg.hookSpeed/(dir.length()||1)));
      } else end.copy(anchor);
      r.group.userData.phase = h.phase;
      r.material.color.setHex(h.target ? cfg.enemyColor : cfg.ropeColor).lerp(warning,h.warning||0);
      const sag = h.phase==='wall' && !h.taut ? Math.min(cfg.maxSag, Math.max(0,h.length-start.distanceTo(end))*.5) : 0;
      prev.copy(start);
      for (let i=0; i<cfg.ropeSegments; i++) {
        const t = (i+1)/cfg.ropeSegments;
        next.lerpVectors(start,end,t); next.y -= 4*sag*t*(1-t);
        dir.subVectors(next,prev);
        transform.scale.set(cfg.ropeThickness,dir.length(),cfg.ropeThickness);
        transform.quaternion.setFromUnitVectors(axis,dir.normalize());
        transform.position.lerpVectors(prev,next,.5); transform.updateMatrix();
        r.cable.setMatrixAt(i,transform.matrix); prev.copy(next);
      }
      r.cable.instanceMatrix.needsUpdate = true; r.head.position.copy(end);
    }
  }
  function sound(event, playTone, gain=1, pan=0) {
    const tone = cfg.sounds[event];
    if (tone) playTone({type:tone[0], f0:tone[1], f1:tone[2], dur:tone[3], gain:tone[4]*gain, pan});
  }
  function tension(ctx, hook) {
    if (!ctx || ctx.state !== 'running' || !hook || (!hook.taut && !hook.reeling)) {
      if (motor) {
        const {osc,gain} = motor, now = osc.context.currentTime;
        gain.gain.setTargetAtTime(0,now,.012); osc.stop(now+.05); motor=null;
      }
      return;
    }
    if (!motor) {
      const osc = ctx.createOscillator(), gain = ctx.createGain();
      gain.gain.value=0; osc.type='triangle'; osc.connect(gain); gain.connect(ctx.destination);
      gain.gain.setTargetAtTime(cfg.loop.gain,ctx.currentTime,.04);
      osc.onended=()=>{osc.disconnect();gain.disconnect();}; osc.start(); motor={osc,gain,hz:0};
    }
    const hz = (hook.reeling ? cfg.loop.reelHz : cfg.loop.tensionHz) * (1+(hook.warning||0));
    if (Math.abs(hz-motor.hz) > .1) {
      motor.hz=hz; motor.osc.frequency.setTargetAtTime(hz,ctx.currentTime,.04);
    }
  }
  return {set,remove,draw,sound,tension,clear() { for(const id of ropes.keys()) remove(id); tension(null,null); }};
}
