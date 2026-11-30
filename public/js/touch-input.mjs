const DEADZONE = 0.12, SPRINT_ON = 0.9, SPRINT_OFF = 0.76;
const LOOK_BLEND = 0.024, MAX_LOOK_LAG_PX = 8;
const directPointer = event => event.pointerType === 'touch' || event.pointerType === 'pen';
const heldActions = ['fire', 'grapple', 'reel'];

export function createTouchInput(root, callbacks) {
  const stick = root.querySelector('#touchStick'), thumb = root.querySelector('#touchThumb');
  const buttons = new Map(Array.from(root.querySelectorAll('button[data-touch]'), b => [b.dataset.touch, b]));
  const navigator = root.ownerDocument?.defaultView?.navigator ?? globalThis.navigator;
  const contacts = new Map();
  let active = false, side = 0, forward = 0, autoSprint = false, manualSprint = false, ads = false;
  let look = null, finishedX = 0, finishedY = 0;

  function held(role) {
    for (const contact of contacts.values()) if (contact.role === role) return true;
    return false;
  }

  function showToggle(role, value) {
    const button = buttons.get(role);
    if (!button) return;
    button.classList.toggle('pressed', value);
    button.setAttribute('aria-pressed', String(value));
  }

  function setAds(value) {
    value = Boolean(value);
    if (ads !== value) showToggle('ads', ads = value);
  }

  root.hidden = true;
  showToggle('ads', false);
  showToggle('sprint', false);

  function moveStick(contact, x, y) {
    const dx = x - contact.x, dy = y - contact.y, distance = Math.hypot(dx, dy);
    const radius = contact.radius, travel = Math.min(1, distance / radius);
    const gain = distance ? Math.max(0, travel - DEADZONE) / ((1 - DEADZONE) * distance) : 0;
    const moving = side !== 0 || forward !== 0;
    side = dx * gain || 0;
    forward = -dy * gain || 0;
    autoSprint = travel >= (autoSprint ? SPRINT_OFF : SPRINT_ON);
    const scale = distance > radius ? radius / distance : 1;
    thumb.style.transform = `translate(${dx * scale}px, ${dy * scale}px)`;
    if (moving && !side && !forward) callbacks.movementEnded();
  }

  function moveLook(contact, x, y) {
    if (x === contact.x && y === contact.y) return;
    contact.dx += x - contact.x;
    contact.dy += y - contact.y;
    contact.x = x;
    contact.y = y;
    contact.remaining = LOOK_BLEND;
  }

  function release(id, notify = true) {
    const { role } = contacts.get(id);
    contacts.delete(id);
    if (root.hasPointerCapture(id)) root.releasePointerCapture(id);
    if (role === 'stick') {
      const moving = side !== 0 || forward !== 0;
      side = forward = 0;
      autoSprint = false;
      stick.classList.remove('live');
      thumb.style.transform = '';
      if (moving && notify) callbacks.movementEnded();
    } else if (role === 'look') {
      look = null;
    } else if (buttons.has(role) && role !== 'ads' && role !== 'sprint' && !held(role)) {
      buttons.get(role).classList.remove('pressed');
      if (heldActions.includes(role) && notify) callbacks[role](false);
    }
  }

  function reset() {
    const releaseActions = heldActions.filter(held), moving = side !== 0 || forward !== 0;
    for (const id of contacts.keys()) release(id, false);
    finishedX = finishedY = 0;
    if (stick.style.left) stick.style.left = stick.style.top = '';
    stick.classList.remove('placed');
    setAds(false);
    if (manualSprint) showToggle('sprint', manualSprint = false);
    for (const role of releaseActions) callbacks[role](false);
    if (moving) callbacks.movementEnded();
  }

  function down(event) {
    if (!active || !directPointer(event)) return;
    event.preventDefault();
    const { pointerId: id, clientX: x, clientY: y } = event;
    if (contacts.has(id)) return;
    const button = event.target.closest('button[data-touch]');
    if (button?.dataset.touch === 'pause') {
      reset();
      if (!active) return;
    }
    root.setPointerCapture(id);
    if (button) {
      const role = button.dataset.touch, alreadyHeld = held(role);
      contacts.set(id, { role });
      try { navigator?.vibrate?.(8); } catch { /* Haptics may be blocked by permissions policy. */ }
      if (role === 'ads') setAds(callbacks.ads());
      else if (role === 'sprint') showToggle(role, manualSprint = !manualSprint);
      else {
        button.classList.add('pressed');
        if (heldActions.includes(role)) { if (!alreadyHeld) callbacks[role](true); }
        else callbacks[role]();
      }
      return;
    }

    const bounds = root.getBoundingClientRect();
    let role = x < bounds.left + bounds.width / 2 ? 'stick' : 'look';
    if (held(role)) role = 'ignored'; // Never promote another finger when the owner leaves.
    const contact = { role, x, y };
    contacts.set(id, contact);
    if (role === 'stick') {
      const { width, height } = stick.getBoundingClientRect();
      contact.radius = Math.max(1, Math.min(width, height) / 2);
      stick.style.left = `${x - bounds.left}px`;
      stick.style.top = `${y - bounds.top}px`;
      stick.classList.add('placed');
      stick.classList.add('live');
    } else if (role === 'look') {
      contact.dx = contact.dy = contact.remaining = 0;
      look = contact;
    }
  }

  function move(event) {
    const contact = contacts.get(event.pointerId);
    if (!contact || !directPointer(event)) return;
    event.preventDefault();
    if (contact.role === 'stick') moveStick(contact, event.clientX, event.clientY);
    if (contact.role === 'look') moveLook(contact, event.clientX, event.clientY);
  }

  function end(event) {
    const contact = contacts.get(event.pointerId);
    if (!contact || !directPointer(event)) return;
    if (event.type === 'lostpointercapture' && event.target !== root) return;
    event.preventDefault();
    if (contact.role === 'look' && event.type === 'pointerup') {
      // A whole swipe can land between frames. Keep its last pixels, but never coast after cancel.
      moveLook(contact, event.clientX, event.clientY);
      finishedX += contact.dx;
      finishedY += contact.dy;
    }
    release(event.pointerId);
  }

  root.addEventListener('pointerdown', down, { passive: false });
  root.addEventListener('pointermove', move, { passive: false });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    root.addEventListener(type, end, { passive: false });
  }
  // WebKit can also dispatch native pinch/pan gestures. Leave menu scrolling and editing alone.
  for (const type of ['touchmove', 'gesturestart']) root.addEventListener(type, e => {
    if (active && e.cancelable) e.preventDefault();
  }, { passive: false });

  return {
    get side() { return side; },
    get forward() { return forward; },
    get sprint() { return autoSprint || manualSprint; },
    setActive(value) {
      if (active === Boolean(value)) return;
      active = Boolean(value);
      if (!active) reset();
      root.hidden = !active;
    },
    reset,
    setAds,
    update(deltaSeconds) {
      if (!(deltaSeconds > 0)) return;
      let dx = finishedX, dy = finishedY;
      finishedX = finishedY = 0;
      if (look && (look.dx || look.dy)) {
        // Retain at most 8 CSS pixels for at most 24 ms after the last sample. Time splits
        // the displacement across frames; it never scales the total distance of a swipe.
        const keep = deltaSeconds < look.remaining ? Math.min(1 - deltaSeconds / look.remaining,
          MAX_LOOK_LAG_PX / Math.hypot(look.dx, look.dy)) : 0;
        const x = look.dx * keep, y = look.dy * keep;
        dx += look.dx - x;
        dy += look.dy - y;
        look.dx = x;
        look.dy = y;
        look.remaining -= deltaSeconds;
      }
      if (dx || dy) callbacks.look(dx, dy);
    }
  };
}
