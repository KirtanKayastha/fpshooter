import { AnimationMixer, LoopOnce, MathUtils } from 'three';

// Each GLB is used by exactly one first-person body. The mixer must own its full rig, not a mesh clone.
export function createWeaponAnimator({ scene, animations }) {
  const frame = scene.getObjectByName('ViewAttachmentFrame');
  const take = name => animations.find(c => c.tracks.length && c.duration > 0 && c.name.split('|').at(-1) === name);
  const idleClip = take('Idle'), shootClip = take('FireWOBullet'), reloadClip = take('Reload');
  console.info(`[weapon] ${scene.userData.source} source takes: ${JSON.stringify(animations.map(c => c.name))}`);
  const fitted = ['muzzle', 'mount'].every(k => scene.userData[k]?.length === 3 && scene.userData[k].every(Number.isFinite));
  if (!frame || !fitted || !shootClip || !reloadClip) throw new Error('Incomplete animated viewmodel or missing Shoot/Reload take');
  console.info(`[weapon] Idle: ${idleClip?.name ?? 'rest-pose fallback (no source Idle take)'}; Shoot: ${shootClip.name}; Reload: ${reloadClip.name}`);

  const mixer = new AnimationMixer(scene);
  const idle = idleClip ? mixer.clipAction(idleClip) : null;
  const shoot = mixer.clipAction(shootClip).setLoop(LoopOnce, 1), reload = mixer.clipAction(reloadClip).setLoop(LoopOnce, 1);
  shoot.clampWhenFinished = reload.clampWhenFinished = true;
  let active = idle, released = false;
  idle?.play();

  function transition(next, seconds, fade) {
    if (active && active !== next) active.setEffectiveWeight(active.getEffectiveWeight());
    if (next) {
      next.reset().setEffectiveWeight(1).setEffectiveTimeScale(1);
      if (seconds) next.setDuration(seconds);
      if (next !== active) {
        if (active) next.crossFadeFrom(active, fade, false);
        else next.fadeIn(fade);
      }
      next.play();
    } else active?.fadeOut(fade); // With no Idle take Three blends back to the original FBX pose.
    active = next;
    released = false;
  }

  function toIdle() {
    if (active !== idle) transition(idle, 0, 0.07);
  }

  return {
    frame,
    idle: toIdle,
    shoot(cooldownSeconds) {
      const seconds = Math.min(shootClip.duration, cooldownSeconds);
      transition(shoot, seconds, Math.min(0.045, seconds * 0.18));
    },
    release() { if (active === shoot) released = true; },
    reload(seconds) { transition(reload, seconds, 0.09); },
    reset() {
      mixer.stopAllAction();
      active = idle;
      released = false;
      idle?.reset().setEffectiveWeight(1).play();
    },
    update(delta, reloadProgress) {
      if (active === shoot && shoot.time === 0) {
        // This shot just started. A slow previous frame must not eat the entire one-shot before its first draw.
        const halfShot = shootClip.duration / shoot.timeScale * 0.5;
        if (delta > halfShot) shoot.startAt(mixer.time + delta - halfShot);
      } else if (active === reload && Number.isFinite(reloadProgress)) {
        // Seek before advancing: late asset loads and clamped frames still land exactly on the gameplay clock.
        reload.time = MathUtils.clamp(reloadProgress, 0, 1) * reloadClip.duration - delta * reload.timeScale;
      }
      mixer.update(delta);
      // Even a click released between frames gets the impulse of the authored one-shot.
      if (active === shoot && (shoot.paused || (released && shoot.time >= shootClip.duration * 0.5))) toIdle();
      if (active === reload && reload.paused) toIdle();
    }
  };
}
