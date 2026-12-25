'use strict';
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

async function loadMap() {
  // WebP أول (٧٣٪ أصغر) والـPNG fallback لو المتصفح مش داعم
  const webpOk = await new Promise((res) => {
    const im = new Image();
    im.onload = () => res(true);
    im.onerror = () => res(false);
    im.src = 'data:image/webp;base64,UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAwA0JaQAA3AA/vuUAAA=';
  });
  if (webpOk) { try { return await loadImage('map.webp'); } catch (_) {} }
  return await loadImage('map.png');
}

async function boot() {
  const resp = await fetch('wahat_web.wasm');
  const bytes = await resp.arrayBuffer();
  const { instance } = await WebAssembly.instantiate(bytes, {});
  wasm = instance.exports;

  const img = await loadMap();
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

  loadEl.style.display = 'none';
  last = performance.now();
  requestAnimationFrame(loop);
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

// ---- touch / pointer ----
let start = null, lastPt = null, moved = false, longTimer = null;
const pxScale = () => canvas.width / canvas.getBoundingClientRect().width;

canvas.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  if (!wasm) return;
  try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
  start = { x: e.clientX, y: e.clientY };
  lastPt = { x: e.clientX, y: e.clientY };
  moved = false;
  longTimer = setTimeout(() => {
    longTimer = null;
    if (!moved && start) { wasm.app_gather(); start = null; }
  }, 450);
}, { passive: false });

canvas.addEventListener('pointermove', (e) => {
  if (!start || !wasm) return;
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
  if (wasm && start && !moved) {
    const r = canvas.getBoundingClientRect();
    const s = canvas.width / r.width;
    wasm.app_tap((e.clientX - r.left) * s, (e.clientY - r.top) * s);
  }
  start = null;
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', () => { start = null; if (longTimer) { clearTimeout(longTimer); longTimer = null; } });

followBtn.addEventListener('click', () => {
  if (!wasm) return;
  const on = wasm.app_toggle_follow();
  followBtn.classList.toggle('off', !on);
});

boot().catch((err) => { loadEl.textContent = 'حصل خطأ: ' + err.message; });
