import { Color, DirectionalLight, Fog, Group, HemisphereLight, PCFShadowMap, SpotLight } from 'three';

export function lightMap(scene, renderer, map, model, quality) {
  const cfg = map.lighting, group = new Group(), shadows = cfg.shadows && quality !== 'low';
  group.name = 'Map lighting';
  scene.add(group);
  scene.background = new Color(cfg.sky);
  scene.fog = new Fog(cfg.sky, ...cfg.fog);
  group.add(new HemisphereLight(...cfg.ambient));
  const sun = new DirectionalLight(...cfg.sun);
  sun.position.fromArray(cfg.sunPosition);
  group.add(sun, sun.target);
  renderer.shadowMap.enabled = !!shadows;
  if (shadows) {
    renderer.shadowMap.type = PCFShadowMap;
    const extent = cfg.shadowExtent, side = quality === 'high' ? 2048 : 1024;
    sun.castShadow = true;
    Object.assign(sun.shadow.camera, { left: -extent, right: extent, top: extent, bottom: -extent, far: extent * 4 });
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.mapSize.set(side, side); sun.shadow.normalBias = 0.04;
    // The bowl is static. Do not submit the entire stadium to a shadow pass every frame.
    sun.shadow.autoUpdate = false; sun.shadow.needsUpdate = true;
  }
  const anisotropy = Math.min(renderer.capabilities.getMaxAnisotropy(), { low: 2, medium: 4, high: 8 }[quality]);
  model.traverse(o => {
    if (!o.isMesh) return;
    const materials = [].concat(o.material);
    o.receiveShadow = !!shadows;
    // A blended decal is not a solid occluder. In particular, the field paint must not shadow the turf.
    o.castShadow = !!shadows && materials.some(m => !m.transparent || m.alphaTest > 0);
    for (const m of materials) if (m.map && m.map.anisotropy !== anisotropy) {
      m.map.anisotropy = anisotropy; m.map.needsUpdate = true;
    }
  });
  const count = quality === 'high' ? cfg.floodlights.length : quality === 'medium' ? 2 : 0;
  for (const [x, y, z] of cfg.floodlights.slice(0, count)) {
    const light = new SpotLight(0xeaf3ff, cfg.floodIntensity, 160, Math.PI / 3, 0.55, 2);
    light.position.set(x, y, z); light.target.position.set(x * 0.4, 0, z * 0.45);
    group.add(light, light.target);
  }
  return () => {
    group.removeFromParent();
    for (const child of group.children) child.dispose?.();
    renderer.shadowMap.enabled = false;
    scene.fog = null;
  };
}
