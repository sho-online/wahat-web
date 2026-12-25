'use strict';
// ---- opening sequence settings ----
const STUDIO_NAME = 'شو';   // shown under «تصميم وتطوير»; change this one line to rename the studio
const SPLASH_TOTAL_MS = 4600;

const canvas = document.getElementById('c');
const ctx = canvas.getContext('2d', { alpha: false });
const loadEl = document.getElementById('load');
const followBtn = document.getElementById('follow');
let wasm = null;

function fit() {
  const cssW = Math.max(320, window.innerWidth);
  const cssH = Math.max(320, window.innerHeight);
  // keep the pixel budget phone-friendly: render at CSS size, capped
  let scale = 1;
  const budget = 760000;
  if (cssW * cssH > budget) scale = Math.sqrt(budget / (cssW * cssH));
  const w = Math.round(cssW * scale), h = Math.round(cssH * scale);
  if (canvas.width === w && canvas.height === h) return false;
  canvas.width = w; canvas.height = h;
  return true;
}

function loadImage(src) {
  return new Promise((res, rej) => {
    const im = new Image();
    im.onload = () => res(im);
    im.onerror = () => rej(new Error('failed to load ' + src));
    im.src = src;
  });
}

async function boot() {
  const resp = await fetch('wahat_web.wasm');
  const bytes = await resp.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  wasm = instance.exports;

  // sprite pack is a separate download, not compiled into the wasm
  await fetchPack('assets_web.pak', false);

  const img = await loadImage('map.webp').catch(() => loadImage('map.png'));
  const mw = img.width, mh = img.height;
  const ptr = wasm.map_alloc(mw, mh);
  const view = new Uint8ClampedArray(wasm.memory.buffer, ptr, mw * mh * 4);
  const off = document.createElement('canvas');
  off.width = mw; off.height = mh;
  const octx = off.getContext('2d');
  octx.drawImage(img, 0, 0);
  view.set(octx.getImageData(0, 0, mw, mh).data);
  wasm.map_commit(mw, mh);

  fit();
  wasm.app_init(canvas.width, canvas.height);
  window.addEventListener('resize', () => { if (fit()) wasm.app_resize(canvas.width, canvas.height); });
  window.addEventListener('orientationchange', () => { if (fit()) wasm.app_resize(canvas.width, canvas.height); });

  const qz = new URLSearchParams(location.search).get('zoom');
  if (qz) {
    const z = parseFloat(qz);
    if (z > 0) wasm.app_zoom(z / wasm.app_zoom_level(), canvas.width / 2, canvas.height / 2);
  }

  loadEl.style.display = 'none';
  // the art pack (farmer + buildings) is fetched in the background, never in the first load:
  // the game is already playable and the units swap over the moment it lands
  setTimeout(loadArt, 400);
  // resolution pyramid: the 2x map art is fetched in the background, only used when zoomed in.
  // the 2x sprite pack is gone: units and buildings come from the art sheet now
  setTimeout(loadHiMap, 1500);
}

let artStarted = false;
async function loadArt() {
  if (artStarted) return;
  artStarted = true;
  try {
    const [units, bld, sold, king] = await Promise.all([
      loadImage('farmer.webp'), loadImage('buildings.webp'), loadImage('soldier.webp'), loadImage('king.webp')]);
    for (const [id, im] of [[0, units], [1, bld], [2, sold], [3, king]]) {
      const w = im.width, h = im.height;
      const ptr = wasm.art_alloc(w, h);
      const off = document.createElement('canvas');
      off.width = w; off.height = h;
      const octx = off.getContext('2d');
      octx.drawImage(im, 0, 0);
      new Uint8ClampedArray(wasm.memory.buffer, ptr, w * h * 4).set(octx.getImageData(0, 0, w, h).data);
      wasm.art_commit(id, w, h);
    }
  } catch (e) { /* no art: the placeholder sprites keep working */ }
}

async function fetchPack(url, merge) {
  const buf = await (await fetch(url)).arrayBuffer();
  const ptr = wasm.pak_alloc(buf.byteLength);
  new Uint8Array(wasm.memory.buffer, ptr, buf.byteLength).set(new Uint8Array(buf));
  if (merge) wasm.pak_merge(buf.byteLength); else wasm.pak_commit(buf.byteLength);
}

async function loadHiMap() {
  try {
    const im = await loadImage('map2.webp');
    const w = im.width, h = im.height;
    const ptr = wasm.map_alloc(w, h);
    const view = new Uint8ClampedArray(wasm.memory.buffer, ptr, w * h * 4);
    const off = document.createElement('canvas');
    off.width = w; off.height = h;
    const octx = off.getContext('2d');
    octx.drawImage(im, 0, 0);
    view.set(octx.getImageData(0, 0, w, h).data);
    wasm.map_hi_commit(w, h);
  } catch (e) { /* no hi level: the 1x map keeps working */ }
}

let last = 0;
function loop(now) {
  const dt = Math.min(now - last, 100);
  last = now;
  const p = wasm.app_frame(dt);
  const w = canvas.width, h = canvas.height;
  const img = new ImageData(new Uint8ClampedArray(wasm.memory.buffer, p, w * h * 4), w, h);
  ctx.putImageData(img, 0, 0);
  requestAnimationFrame(loop);
}

// Safari: block scroll, zoom and the callout on the canvas
['touchstart', 'touchmove', 'touchend', 'gesturestart'].forEach((ev) => {
  canvas.addEventListener(ev, (e) => { e.preventDefault(); }, { passive: false });
});

// ---- touch / pointer: one finger pans with momentum, two fingers pinch-zoom ----
const pointers = new Map();
let start = null, lastPt = null, moved = false, longTimer = null;
let pinchPrev = 0;
const pxScale = () => canvas.width / canvas.getBoundingClientRect().width;

function pinchState() {
  const pts = [...pointers.values()];
  if (pts.length < 2) return null;
  const [a, b] = pts;
  return {
    dist: Math.hypot(a.x - b.x, a.y - b.y),
    mx: (a.x + b.x) / 2,
    my: (a.y + b.y) / 2,
  };
}

canvas.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  if (!wasm) return;
  try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (pointers.size === 2) {
    // second finger down: stop any pan, start pinching
    moved = true;
    if (longTimer) { clearTimeout(longTimer); longTimer = null; }
    const st = pinchState();
    pinchPrev = st ? st.dist : 0;
    return;
  }
  if (pointers.size > 2) return;

  start = { x: e.clientX, y: e.clientY };
  lastPt = { x: e.clientX, y: e.clientY };
  moved = false;
  longTimer = setTimeout(() => {
    longTimer = null;
    if (!moved && start && pointers.size === 1) { wasm.app_gather(); start = null; }
  }, 450);
}, { passive: false });

canvas.addEventListener('pointermove', (e) => {
  if (!wasm || !pointers.has(e.pointerId)) return;
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

  if (pointers.size >= 2) {
    const st = pinchState();
    if (st && pinchPrev > 0) {
      const factor = st.dist / pinchPrev;
      if (Math.abs(factor - 1) > 0.002) {
        const r = canvas.getBoundingClientRect();
        const s = canvas.width / r.width;
        wasm.app_zoom(factor, (st.mx - r.left) * s, (st.my - r.top) * s);
      }
      pinchPrev = st.dist;
    }
    return;
  }

  if (!start) return;
  const dx = e.clientX - lastPt.x, dy = e.clientY - lastPt.y;
  if (Math.abs(e.clientX - start.x) + Math.abs(e.clientY - start.y) > 8) {
    moved = true;
    if (longTimer) { clearTimeout(longTimer); longTimer = null; }
  }
  if (moved) {
    const s = pxScale();
    wasm.app_drag(dx * s, dy * s);
  }
  lastPt = { x: e.clientX, y: e.clientY };
}, { passive: true });

function endPointer(e) {
  if (longTimer) { clearTimeout(longTimer); longTimer = null; }
  const had = pointers.has(e.pointerId);
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinchPrev = 0;

  if (wasm && had && start && !moved && pointers.size === 0) {
    const r = canvas.getBoundingClientRect();
    const s = canvas.width / r.width;
    wasm.app_tap((e.clientX - r.left) * s, (e.clientY - r.top) * s);
  }
  if (pointers.size === 0) start = null;
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', (e) => {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) pinchPrev = 0;
  if (pointers.size === 0) start = null;
  if (longTimer) { clearTimeout(longTimer); longTimer = null; }
});

followBtn.addEventListener('click', () => {
  if (!wasm) return;
  const on = wasm.app_toggle_follow();
  followBtn.classList.toggle('off', !on);
});

// ---- opening sequence: logo -> blackout -> credit -> game (tap to skip) ----
function runSplash(done) {
  const sp = document.getElementById('splash');
  const logo = document.getElementById('spLogo');
  const credit = document.getElementById('spCredit');
  document.getElementById('spStudio').textContent = STUDIO_NAME;
  document.getElementById('spWord').textContent = STUDIO_NAME;

  const img = document.getElementById('spImg');
  if (img) {
    img.addEventListener('load', () => { img.hidden = false; document.getElementById('spWord').hidden = true; });
    img.addEventListener('error', () => { img.hidden = true; });
  }

  let finished = false;
  const timers = [];
  const finish = () => {
    if (finished) return;
    finished = true;
    timers.forEach(clearTimeout);
    sp.style.opacity = '0';
    setTimeout(() => { sp.style.display = 'none'; sp.remove(); done(); }, 360);
  };

  requestAnimationFrame(() => { logo.style.opacity = '1'; logo.style.transform = 'scale(1)'; });
  timers.push(setTimeout(() => { logo.style.opacity = '0'; }, 1500));       // logo out
  timers.push(setTimeout(() => { credit.style.opacity = '1'; }, 2900));      // after the blackout
  timers.push(setTimeout(finish, SPLASH_TOTAL_MS));

  sp.addEventListener('pointerdown', finish);
  window.addEventListener('keydown', finish, { once: true });
}

let gameReady = false, splashDone = false;
function startWhenBoth() {
  if (!gameReady || !splashDone) return;
  last = performance.now();
  requestAnimationFrame(loop);
}

boot().then(() => { gameReady = true; startWhenBoth(); })
      .catch((err) => { loadEl.textContent = 'حصل خطأ: ' + err.message; });
runSplash(() => { splashDone = true; startWhenBoth(); });

