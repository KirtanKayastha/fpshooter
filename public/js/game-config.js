(function () {
  'use strict';
  // World geometry, player dimensions, and velocities use metres and seconds.
  const maps = typeof module !== 'undefined' && module.exports ? require('./maps') : globalThis.GameMaps;
  const config = Object.freeze({
    arenaUrl: maps.list[0].model, walkSpeed: 4.5, sprintSpeed: 7,
    height: 1.8, eyeHeight: 1.65, radius: 0.33, crouchDrop: 0.62,
    gravity: 30, jumpSpeed: 9.5, stepHeight: 0.32, boost: 1.35,
    grapple: Object.freeze({
      // Metres, seconds, m/s and m/s². All angles below are degrees.
      keys: Object.freeze({ action: 'Space', reel: Object.freeze(['ShiftLeft', 'ShiftRight']), wheelSign: 1 }),
      maxRange: 60, hookSpeed: 120, reelSpeed: 14, minRopeLength: 1.25, wheelStep: 1.5,
      airControlForce: 12, maxSwingSpeed: 45, releaseBoost: 2, cooldown: 0.5,
      doubleTapWindow: 0.3, inputLock: 0.15, aimAssistAngle: 5, mobileSurfaceAngle: 4,
      enemyPullSpeed: 35, takedownRange: 2, takedownCooldown: 1, enemyTurnSpeed: 110,
      lookAngle: 15, reactionTime: 0.3, retaliationTime: 1, bonusPoints: 25, chestDrop: 0.55,
      groundBrake: 32, substep: 1 / 120, contactTolerance: 0.045,
      bodyRadius: 0.65, headRadius: 0.19, aimPreviewHz: 16,
      ropeColor: 0x63e8e0, enemyColor: 0xff5159, warningColor: 0xff1b32, ropeThickness: 0.035,
      ropeSegments: 8, maxSag: 1.4, fovGain: 0.25, pullPunch: 6, maxTilt: 5, feedbackTime: 0.1,
      // One-shot tuples: oscillator, start Hz, end Hz, duration (s), gain.
      sounds: Object.freeze({ fire: ['triangle',320,1120,.09,.13], miss: ['sine',190,90,.07,.12],
        wall: ['triangle',970,280,.09,.16], enemy: ['sawtooth',450,145,.1,.10],
        release: ['sine',570,245,.09,.12], broken: ['sawtooth',620,65,.15,.14],
        takedown: ['triangle',260,42,.15,.23] }),
      loop: Object.freeze({ tensionHz: 77, reelHz: 158, gain: 0.025 })
    }),
    movementSpeed(sprint, crouch, ads, boosted) {
      const stance = Math.max(0, Math.min(1, crouch));
      const base = sprint && !ads && stance < 0.05 ? config.sprintSpeed : config.walkSpeed;
      return base * (1 - 0.4 * stance) * (ads ? 0.65 : 1) * (boosted ? config.boost : 1);
    }
  });
  if (typeof module !== 'undefined' && module.exports) module.exports = config;
  else globalThis.GameConfig = config;
})();
