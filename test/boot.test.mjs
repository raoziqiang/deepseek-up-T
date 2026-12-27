import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../plugins/dsh-whale-splash/assets/splash.js', import.meta.url), 'utf8');
const ready = new Map(), events = new Map(), timers = new Set(), frames = new Set();
const draw = new Proxy({
  createImageData: (w, h) => ({data: new Uint8ClampedArray(w * h * 4)}),
  createLinearGradient: () => ({addColorStop() {}}),
  createRadialGradient: () => ({addColorStop() {}}),
}, {get: (obj, prop) => obj[prop] ?? ((...args) => {
  for (const arg of args) if (typeof arg === 'number') assert.ok(Number.isFinite(arg));
})});
function node() {
  return {
    children: [], style: {}, listeners: {},
    setAttribute(k, v) { this[k] = v; },
    getContext() { return draw; },
    appendChild(n) { this.children.push(n); n.parentNode = this; },
    insertBefore(n) { this.children.unshift(n); },
    removeChild(n) { this.children.splice(this.children.indexOf(n), 1); n.parentNode = null; },
    addEventListener(k, f) { this.listeners[k] = f; },
  };
}
const body = node();
const document = { body, createElement: node, readyState: 'loading', addEventListener(k, f) { ready.set(k, f); } };
const window = {
  innerWidth: 1280, innerHeight: 800, devicePixelRatio: 2,
  requestAnimationFrame(f) { frames.add(f); return f; },
  cancelAnimationFrame(f) { frames.delete(f); },
  addEventListener(k, f) { events.set(k, f); },
  removeEventListener(k) { events.delete(k); },
  matchMedia: () => ({matches: false})
};
const memory = new Map();
const ctx = {
  window, document, performance: {now: () => 0},
  sessionStorage: {getItem: k => memory.get(k), setItem: (k, v) => memory.set(k, v)},
  localStorage: {getItem: () => null},
  setTimeout(f) { timers.add(f); return f; }, clearTimeout(f) { timers.delete(f); }
};
const load = () => vm.runInNewContext(source, ctx);
const advance = ms => { const [f] = frames; frames.delete(f); f(ms); };
const replay = () => events.get('dsh-up-t:replay')();
const clean = () => {
  assert.equal(body.children.length, 0);
  assert.equal(frames.size + timers.size, 0);
  assert.deepEqual([...events.keys()], ['dsh-up-t:replay']);
};
load(); load();
assert.equal(body.children.length, 0);
ready.get('DOMContentLoaded')();
const [overlay] = body.children;
assert.equal(overlay['aria-hidden'], 'true');
assert.equal(memory.get('dsh-up-t:boot-played'), '1');
assert.equal(overlay.children[1].textContent, 'DeepSeek');
assert.equal(overlay.children[1].children[0].textContent, 'HARNESS');
for (const t of [600, 1500, 2200, 2290, 2450, 3200]) advance(t);
assert.equal(overlay.children[1].style.opacity, '1');
window.innerWidth = 380;
advance(4500);
assert.equal(overlay.children[0].width, 760);
assert.ok(Number(overlay.style.opacity) < 1);
advance(4800);
clean();
delete window.__DSH_UP_T_BOOT__;
document.readyState = 'complete';
load();
clean();
const key = {preventDefault() {}, stopPropagation() {}};
replay();
const [oldTimeout] = timers;
replay();
oldTimeout();
assert.equal(body.children.length, 1);
events.get('keydown')(key);
clean();
replay();
body.children[0].listeners.pointerdown(key);
clean();
replay();
[...timers][0]();
clean();
memory.clear();
delete window.__DSH_UP_T_BOOT__;
ctx.localStorage.getItem = () => '{"boot":false}';
load();
clean();
window.matchMedia = () => ({ matches: true });
replay();
clean();
console.log('Boot: timeline, resize, single injection, replay, cleanup, skips and preferences passed.');
