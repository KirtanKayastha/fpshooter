import assert from 'node:assert/strict';
import test from 'node:test';
import { createTouchInput } from '../public/js/touch-input.mjs';

function fixture({ diameter = 100, sprint = true, haptics = 'available' } = {}) {
  const captures = new Set(), listeners = new Map(), positions = new Map();
  const history = [], on = {}, vibrations = [];
  let writes = 0;
  function element(role) {
    const classes = new Set(), attributes = new Map();
    return {
      dataset: { touch: role },
      style: new Proxy({}, { set(obj, key, value) { writes++; obj[key] = value; return true; } }),
      classList: {
        add(c) { writes++; classes.add(c); }, remove(c) { writes++; classes.delete(c); },
        toggle(c, flag) { if (flag) this.add(c); else this.remove(c); }, contains: c => classes.has(c)
      },
      setAttribute(k, v) { writes++; attributes.set(k, String(v)); }, getAttribute: k => attributes.get(k),
      closest(selector) { return role && selector === 'button[data-touch]' ? this : null; }
    };
  }
  const stick = element(), thumb = element(), buttons = {};
  for (const name of ['fire', 'ads', 'jump', 'reload', 'sprint', 'weapon', 'pause', 'grapple', 'reel']) {
    if (name !== 'sprint' || sprint) buttons[name] = element(name);
  }
  stick.getBoundingClientRect = () => ({ width: diameter, height: diameter });
  const navigator = {};
  if (haptics !== 'absent') navigator.vibrate = ms => {
    vibrations.push(ms);
    if (haptics === 'denied') throw new Error('Vibration blocked');
  };
  const root = Object.assign(element(), {
    getBoundingClientRect: () => ({ left: 80, top: 40, width: 480, height: 300 }),
    querySelector: s => ({ '#touchStick': stick, '#touchThumb': thumb })[s],
    querySelectorAll: s => s === 'button[data-touch]' ? Object.values(buttons) : [],
    ownerDocument: { defaultView: { navigator } }, addEventListener: (type, fn) => listeners.set(type, fn),
    setPointerCapture: id => captures.add(id), hasPointerCapture: id => captures.has(id),
    releasePointerCapture: id => assert.ok(captures.delete(id))
  });
  const callbacks = {};
  for (const name of ['look', 'fire', 'ads', 'jump', 'reload', 'weapon', 'pause', 'movementEnded', 'grapple', 'reel']) {
    callbacks[name] = (...args) => { history.push([name, ...args]); return on[name]?.(...args); };
  }
  const input = createTouchInput(root, callbacks);
  function pointer(kind, id, x, y, button, pointerType = 'touch') {
    const type = kind === 'lost' ? 'lostpointercapture' : 'pointer' + kind;
    const [lastX, lastY] = positions.get(id) ?? [0, 0];
    x ??= lastX; y ??= lastY;
    positions.set(id, [x, y]);
    if (kind === 'lost') captures.delete(id);
    // Hit a child of the button on down; later events go to the capture owner.
    const target = button && !captures.has(id) ? { closest: s => buttons[button].closest(s) } : root;
    let prevented = false;
    listeners.get(type)({ type, pointerId: id, pointerType, clientX: x, clientY: y, target,
      preventDefault() { prevented = true; } });
    return prevented;
  }
  const calls = name => history.filter(([n]) => n === name).map(([, ...args]) => args);
  return { input, root, stick, thumb, buttons, captures, history, calls, on, vibrations, pointer, get writes() { return writes; } };
}

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);

test('grapple/reel hold per finger; releasing one or cancelling play clears only the owned actions', () => {
  const {input,pointer,calls}=fixture(); input.setActive(true);
  pointer('down',1,120,150,'grapple'); pointer('down',2,170,150,'reel');pointer('down',3,420,160,'fire');
  pointer('move',1,400,200);pointer('up',2);assert.deepEqual(calls('reel'),[[true],[false]]);
  assert.deepEqual(calls('grapple'),[[true]]);input.setActive(false);
  assert.deepEqual(calls('grapple'),[[true],[false]]);assert.deepEqual(calls('fire'),[[true],[false]]);
});

test('stick, look and fire stay independent; ignored fingers never inherit a vacant role', () => {
  const { input, pointer, captures, history, vibrations } = fixture();
  input.setActive(true);
  for (const args of [[11, 290, 140], [12, 480, 180], [13, 150, 200, 'fire'], [21, 120, 100], [22, 500, 120]]) {
    assert.ok(pointer('down', ...args));
  }
  assert.deepEqual([...captures], [11, 12, 13, 21, 22]);
  for (const [id, x] of [[13, 450], [21, 480], [22, 140]]) assert.ok(pointer('move', id, x, 160));
  input.update(1);
  assert.deepEqual(history, [['fire', true]]);
  assert.deepEqual([input.side, input.forward], [0, 0]);
  pointer('move', 11, 500, 140);
  pointer('move', 12, 160, 198);
  input.update(1);
  near(input.side, 1);
  assert.deepEqual(history.at(-1), ['look', -320, 18]);
  pointer('up', 11); pointer('up', 12);
  pointer('move', 21, 100, 220); pointer('move', 22, 480, 90);
  input.update(1);
  assert.deepEqual([input.side, input.forward], [0, 0]);
  assert.deepEqual(history, [['fire', true], ['look', -320, 18], ['movementEnded']]);
  pointer('down', 31, 100, 120); pointer('move', 31, 100, 20);
  near(input.forward, 1);
  pointer('up', 13);
  assert.deepEqual(history.at(-1), ['fire', false]);
  assert.deepEqual(vibrations, [8]);
});

test('floating stick uses its rendered radius, radial deadzone, unit cap and sprint hysteresis', () => {
  for (const diameter of [100, 200]) {
    const { input, pointer, stick, thumb, root, calls } = fixture({ diameter });
    input.setActive(true);
    pointer('down', 0, 200, 150);
    assert.deepEqual([stick.style.left, stick.style.top, stick.classList.contains('live')], ['120px', '110px', true]);
    const r = diameter / 2, drag = (x, y) => pointer('move', 0, 200 + x * r, 150 + y * r);
    drag(0.08, -0.08);
    assert.deepEqual([input.side, input.forward], [0, 0]);
    drag(0.1, -0.1);
    assert.ok(input.side > 0 && input.forward > 0, 'diagonal clears the circular deadzone');
    drag(0.3, -0.4);
    const halfStrength = (0.5 - 0.12) / (1 - 0.12);
    near(input.side, 0.6 * halfStrength); near(input.forward, 0.8 * halfStrength);
    for (const [travel, sprint] of [[0.85, false], [0.95, true], [0.82, true], [0.7, false]]) {
      drag(travel, 0); assert.equal(input.sprint, sprint);
    }
    drag(0, 0); drag(0.02, 0);
    assert.equal(calls('movementEnded').length, 1, 'entering the deadzone sends one immediate stop');
    drag(4, 3);
    near(input.side, 0.8); near(input.forward, -0.6); near(Math.hypot(input.side, input.forward), 1);
    assert.equal(thumb.style.transform, `translate(${0.8 * r}px, ${0.6 * r}px)`);
    pointer(diameter === 100 ? 'up' : 'cancel', 0);
    assert.deepEqual([input.side, input.forward, input.sprint, calls('movementEnded').length], [0, 0, false, 2]);
    assert.deepEqual([stick.classList.contains('live'), thumb.style.transform, stick.style.left], [false, '', '120px']);
    input.reset();
    assert.deepEqual([stick.style.left, stick.style.top, root.hidden], ['', '', false]);
  }
});

test('look emits at most once per frame and conserves signed pixels at 30, 60, 144 and 240 Hz', () => {
  for (const hz of [30, 60, 144, 240]) {
    const { input, pointer, calls } = fixture();
    input.setActive(true);
    pointer('down', 4, 450, 120);
    pointer('move', 4, 432, 138); pointer('move', 4, 510, 96);
    input.update(0);
    assert.deepEqual(calls('look'), []);
    let dx = 0, dy = 0, frames = 0;
    while (frames / hz < 0.024) {
      input.update(1 / hz); frames++;
      const samples = calls('look');
      assert.ok(samples.length <= frames);
      if (frames === 1 && hz >= 144) {
        const [x, y] = samples[0];
        assert.ok(x > 0 && x < 60 && y < 0 && y > -24);
        assert.ok(Math.hypot(60 - x, -24 - y) <= 8 + 1e-8, 'smoothing cannot hide a long swipe');
      }
    }
    for (const [x, y] of calls('look')) { dx += x; dy += y; }
    near(dx, 60); near(dy, -24);
    const n = calls('look').length;
    input.update(1); input.update(1);
    assert.equal(calls('look').length, n, 'no drift when the finger stops');
  }
});

test('release preserves final look pixels; cancel, lost capture and reset discard only uncommitted look', () => {
  const { input, pointer, calls } = fixture();
  input.setActive(true);
  pointer('down', 1, 400, 100); pointer('move', 1, 416, 116); pointer('up', 1, 422, 118);
  pointer('down', 2, 480, 180); pointer('move', 2, 240, 20); pointer('cancel', 2, 0, 0);
  assert.deepEqual(calls('look'), []);
  input.update(1 / 144); input.update(1);
  assert.deepEqual(calls('look'), [[22, 18]], 'canceled second gesture does not erase the first');
  pointer('down', 3, 450, 120); pointer('move', 3, 474, 120);
  input.update(0.004);
  assert.ok(calls('look')[1][0] < 24);
  pointer('lost', 3); assert.equal(pointer('move', 3, 500, 150), false);
  input.update(1);
  assert.equal(calls('look').length, 2);
  pointer('down', 4, 400, 100); pointer('up', 4, 416, 106);
  input.reset(); input.update(1);
  assert.equal(calls('look').length, 2, 'reset also drops accepted strokes awaiting a frame');
});

test('fire transitions only on first down and last release, cancel, loss or reset', () => {
  const { input, pointer, calls, buttons, captures, root } = fixture();
  input.setActive(true);
  for (const last of ['up', 'cancel', 'lost', 'reset']) {
    const n = calls('fire').length;
    pointer('down', 17, 450, 100, 'fire'); pointer('down', 29, 450, 100, 'fire');
    pointer('move', 29, 100, 200); pointer('cancel', 17);
    assert.deepEqual(calls('fire').slice(n), [[true]]);
    assert.ok(buttons.fire.classList.contains('pressed'));
    if (last === 'reset') input.reset(); else pointer(last, 29);
    pointer('up', 29); pointer('lost', 17); input.reset();
    assert.deepEqual(calls('fire').slice(n), [[true], [false]]);
    assert.deepEqual([buttons.fire.classList.contains('pressed'), captures.size, root.hidden], [false, 0, false]);
  }
});

test('buttons are edge-triggered; toggles reflect the game ADS result and manual sprint latch', () => {
  const { input, pointer, calls, buttons, on } = fixture({ haptics: 'denied' });
  input.setActive(true);
  for (const role of ['jump', 'reload', 'weapon']) {
    pointer('down', 1, 450, 100, role); pointer('move', 1, 100, 200);
    assert.ok(buttons[role].classList.contains('pressed'));
    pointer('up', 1);
    assert.equal(buttons[role].classList.contains('pressed'), false);
    assert.equal(calls(role).length, 1, 'denied vibration cannot interrupt the action');
  }
  const tap = role => { pointer('down', 1, 450, 100, role); pointer('up', 1); };
  for (const accepted of [false, true]) {
    on.ads = () => accepted; tap('ads');
    assert.equal(buttons.ads.getAttribute('aria-pressed'), String(accepted));
    assert.equal(buttons.ads.classList.contains('pressed'), accepted);
  }
  input.setAds(false);
  assert.equal(buttons.ads.getAttribute('aria-pressed'), 'false');
  assert.equal(calls('ads').length, 2, 'external display sync does not request an ADS change');
  for (const expected of [true, false, true]) {
    tap('sprint');
    assert.deepEqual([input.sprint, buttons.sprint.classList.contains('pressed'), buttons.sprint.getAttribute('aria-pressed')],
      [expected, expected, String(expected)]);
  }
  input.reset(); assert.equal(input.sprint, false);
});

test('pause stops movement and fire and clears pending look before the game disables the overlay', () => {
  const { input, pointer, on, calls, buttons, root, captures } = fixture();
  input.setActive(true);
  pointer('down', 1, 100, 150); pointer('move', 1, 100, 70);
  pointer('down', 2, 400, 100); pointer('move', 2, 420, 130);
  pointer('down', 3, 450, 160, 'fire'); pointer('down', 4, 470, 200, 'sprint'); input.setAds(true);
  on.pause = () => {
    assert.deepEqual([input.side, input.forward, input.sprint], [0, 0, false]);
    assert.deepEqual(calls('fire'), [[true], [false]]);
    assert.equal(calls('movementEnded').length, 1);
    assert.equal(buttons.ads.getAttribute('aria-pressed'), 'false');
    assert.equal(buttons.sprint.getAttribute('aria-pressed'), 'false');
    assert.ok(buttons.pause.classList.contains('pressed'));
    input.setActive(false);
  };
  assert.ok(pointer('down', 5, 500, 60, 'pause'));
  assert.deepEqual([root.hidden, captures.size, buttons.pause.classList.contains('pressed')], [true, 0, false]);
  input.update(1);
  assert.deepEqual(calls('look'), []);
  input.setActive(true);
  for (const id of [1, 2, 3, 4, 5]) assert.equal(pointer('move', id, 200, 200), false);
  assert.equal(calls('pause').length, 1);
});

test('disabled and mouse events are untouched; pen works without vibration or a sprint button; idle has no DOM writes', () => {
  const f = fixture({ sprint: false, haptics: 'absent' });
  const { input, root, pointer, captures, calls } = f;
  assert.ok(root.hidden);
  assert.equal(pointer('down', 1, 450, 180, 'fire'), false);
  input.setActive(true); assert.equal(root.hidden, false);
  for (const kind of ['down', 'move', 'up']) assert.equal(pointer(kind, 3, 450, 180, 'fire', 'mouse'), false);
  assert.deepEqual([captures.size, calls('fire').length], [0, 0]);
  assert.ok(pointer('down', 7, 200, 150, undefined, 'pen'));
  pointer('move', 7, 200, 70, undefined, 'pen');
  assert.equal(input.sprint, true);
  pointer('down', 8, 450, 180, 'fire', 'pen');
  assert.equal(pointer('up', 8, 450, 180, undefined, 'mouse'), false);
  input.setActive(false);
  assert.deepEqual([input.forward, input.sprint, root.hidden, captures.size], [0, false, true, 0]);
  assert.deepEqual(calls('fire'), [[true], [false]]);
  input.reset(); assert.ok(root.hidden);
  input.setActive(true);
  const before = f.writes;
  for (let i = 0; i < 120; i++) { input.update(1 / 60); input.setAds(false); }
  assert.equal(f.writes, before);
});
