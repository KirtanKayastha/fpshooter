const key = 'fps.touch.settings';

export const profiles = {
  low:    { dpr: 1,    pixels: 960 * 540,   detail: 5, sparks: 3, mapMs: 125, practiceBots: 2 },
  medium: { dpr: 1.25, pixels: 1280 * 720,  detail: 7, sparks: 5, mapMs: 100, practiceBots: 3 },
  high:   { dpr: 1.5,  pixels: 1920 * 1080, detail: 9, sparks: 8, mapMs: 80,  practiceBots: 3 }
};

export function readTouchSettings(defaultQuality = 'low') {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(key)); } catch {}
  return {
    quality: Object.hasOwn(profiles, saved?.quality) ? saved.quality : defaultQuality,
    sensitivity: Number.isFinite(saved?.sensitivity) ? Math.max(0.5, Math.min(2.5, saved.sensitivity)) : 1,
    assist: saved?.assist !== false
  };
}

export function saveTouchSettings(settings) {
  try { localStorage.setItem(key, JSON.stringify(settings)); } catch {}
}
