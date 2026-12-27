// Orbital dawn · self-contained classic script for the DSH renderer.
(function () {
  'use strict';
  if (window.__DSH_UP_T_BOOT__) return;
  window.__DSH_UP_T_BOOT__ = true;

  const KEY = 'dsh-up-t:boot-played';
  const DURATION = 4800;
  const TAU = Math.PI * 2;
  const smooth = (a, b, x) => {
    const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  let active = null;

  // Low-resolution, multiscale interstellar dust. Generated once per run.
  function nebula(random) {
    const layer = document.createElement('canvas');
    const w = layer.width = 320, h = layer.height = 192;
    const c = layer.getContext('2d');
    const pixels = c.createImageData(w, h);
    const grid = Float32Array.from({ length: 256 * 256 }, random);
    function noise(x, y) {
      const a = Math.floor(x), b = Math.floor(y);
      const u = smooth(0, 1, x - a), v = smooth(0, 1, y - b);
      const i = a & 255, j = (a + 1) & 255, k = (b & 255) * 256, l = ((b + 1) & 255) * 256;
      return (grid[k + i] * (1 - u) + grid[k + j] * u) * (1 - v)
        + (grid[l + i] * (1 - u) + grid[l + j] * u) * v;
    }
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const u = x / w - .5, v = y / h - .5;
      const warp = noise(u * 6, v * 5) - .5;
      const height = v + u * .55 + warp * .26 + Math.sin(u * 7) * .045;
      let clouds = 0;
      for (let i = 0, f = 1; i < 6; i++, f *= 2) {
        clouds += (noise((u * 5 + warp) * f, height * f * 9) - .46) / Math.sqrt(f);
      }
      const ridge = Math.exp(-Math.abs(height) * 9);
      const fog = ridge * (.25 + Math.pow(Math.max(0, clouds + .45), 2)) *
        (1 - smooth(.22, .66, Math.hypot(u, v)));
      const purple = smooth(-.26, .22, u + warp * .25);
      const k = (y * w + x) * 4;
      pixels.data[k] = 2 + fog * (1 + purple * 32);
      pixels.data[k + 1] = 4 + fog * (32 - purple * 21);
      pixels.data[k + 2] = 13 + fog * (52 + purple * 23);
      pixels.data[k + 3] = 255;
    }
    c.putImageData(pixels, 0, 0);
    return layer;
  }

  const ice = '90,217,255', violet = '142,92,255', gold = '255,193,108', blue = '46,110,255';
  function scene(canvas, label) {
    const c = canvas.getContext('2d', { alpha: false });
    if (!c) throw Error('Canvas unavailable');
    let seed = 361;
    const rand = () => (seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296;
    const sky = nebula(rand);
    const stars = Array.from({ length: 840 }, (_, i) => {
      const angle = rand() * TAU, r = .025 + rand() * .94;
      return { x: Math.cos(angle) * r, y: Math.sin(angle) * r, z: rand(),
        size: .35 + rand() ** 4 * 1.4, phase: rand() * TAU,
        color: i % 43 === 0 ? gold : (i % 4 ? ice : violet) };
    });
    const dust = Array.from({ length: 1150 }, (_, i) => ({
      a: rand() * TAU, r: .81 + rand() ** 2 * .52, elevation: (rand() - .5) * .18,
      speed: .57 + rand() * .54, size: .45 + rand() ** 3 * 1.65,
      color: i % 38 === 0 ? gold : (i % 3 ? ice : violet),
    }));
    let w, h, unit, dpr;
    function size() {
      w = Math.max(1, window.innerWidth);
      h = Math.max(1, window.innerHeight);
      unit = Math.min(w * .345, h * .48);
      dpr = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(3200000 / (w * h)));
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      label.style.fontSize = Math.max(15, unit * .206) + 'px';
    }
    function glow(x, y, rx, ry, rgb, opacity) {
      if (opacity <= .001 || rx <= 0 || ry <= 0) return;
      c.save();
      c.translate(x, y);
      c.scale(rx, ry);
      const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
      g.addColorStop(0, 'rgba(' + rgb + ',' + opacity + ')');
      g.addColorStop(.25, 'rgba(' + rgb + ',' + opacity * .47 + ')');
      g.addColorStop(1, 'rgba(' + rgb + ',0)');
      c.fillStyle = g;
      c.fillRect(-1, -1, 2, 2);
      c.restore();
    }
    function flare(x, y, n, color, opacity) {
      glow(x, y, n, n, color, opacity * .65);
      glow(x, y, n * 2.6, n * .032, color, opacity * .9);
      glow(x, y, n * .022, n * .46, '225,249,255', opacity * .84);
      glow(x, y, n * .13, n * .13, '255,255,255', opacity);
    }

    // Oblique perspective. The camera rolls, approaches the core, then clears
    // the orbital plane as a light wave pushes the remaining dust outwards.
    function draw(t) {
      if (w !== window.innerWidth || h !== window.innerHeight) size();
      const dive = smooth(.05, 2.14, t), pinch = smooth(1.52, 2.28, t);
      const flash = Math.exp(-Math.pow((t - 2.29) / .19, 2));
      const reveal = smooth(2.24, 3.17, t), coast = smooth(2.28, 4.8, t);
      const settle = 1 - (1 - reveal) ** 3;
      const phase = t * .68 + dive * 1.5 + pinch * 1.5 - coast * .92;
      const radius = unit * ((.53 + dive * .61) * (1 - pinch * .96) + settle * .93 + coast * .06);
      const pitch = .34 - dive * .26 + settle * .45 + coast * .06;
      const roll = -.56 + dive * .82 - settle * .5 + coast * .15;
      const zoom = 1 + dive * .15 + settle * .13;
      const x0 = w * .5, y0 = h * .5;
      c.setTransform(dpr, 0, 0, dpr, x0 * dpr, y0 * dpr);
      c.globalCompositeOperation = 'source-over';
      c.globalAlpha = 1;
      c.drawImage(sky, -w * zoom / 2, -h * zoom / 2, w * zoom, h * zoom);
      c.globalCompositeOperation = 'lighter';
      glow(0, 0, unit * 1.5, unit, blue, .13 + .2 * flash);

      const flight = t * .045 + dive * .28 + smooth(1.97, 2.75, t) * .91;
      const warp = .002 + .038 * (1 - reveal) + flash * .28;
      for (const s of stars) {
        const depth = 1.06 - ((s.z + flight) % 1);
        const x = s.x * w * .49 / depth, y = s.y * h * .64 / depth;
        if (Math.abs(x) > w * .76 || Math.abs(y) > h * .76) continue;
        const alpha = (.25 + .48 * (1 - depth)) * (.77 + .22 * Math.sin(t * 2 + s.phase));
        c.strokeStyle = 'rgba(' + s.color + ',' + alpha + ')';
        c.lineWidth = s.size;
        const trail = warp / (.39 + depth);
        c.beginPath();
        c.moveTo(x * (1 - trail), y * (1 - trail));
        c.lineTo(x, y);
        c.stroke();
        if (s.size > 1.67 && depth < .7) glow(x, y, 6, 6, s.color, alpha * .6);
      }

      c.save();
      c.rotate(roll);
      const scale = unit / 380;
      const arc = c.createLinearGradient(-radius, 0, radius, 0);
      arc.addColorStop(0, '#ae75ff'); arc.addColorStop(.3, '#6052fa');
      arc.addColorStop(.6, '#328eff'); arc.addColorStop(1, '#aefaff');
      const spin = phase * .67;
      function point(angle, ring, inclination, elevation) {
        const sin = Math.sin(angle), cos = Math.cos(angle);
        const perspective = 1 / (1 - .16 * cos * Math.cos(inclination));
        const v = radius * perspective;
        return [v * ring * sin, v * (ring * cos * inclination + elevation)];
      }
      // Thin filaments with a wider additive penumbra on the primary paths.
      for (let i = 0; i < 15; i++) {
        const main = i < 3, direction = i % 2 ? -1 : 1;
        const start = i * 2.4 + spin * (1 + i * .032);
        const ring = main ? 1 + i * .082 : .85 + i * .023;
        const tilt = pitch + Math.cos(i * 4.7 + t * .8) * (main ? .09 : .19);
        const length = (main ? 4.8 : 2.9) * (.33 + .67 * smooth(0, 1, t));
        c.beginPath();
        for (let j = 0; j <= 100; j++) {
          const a = start + direction * length * (j / 100 - 1);
          const p = point(a, ring, tilt, Math.sin(a * 3 + i + t) * .018);
          if (j) c.lineTo(p[0], p[1]); else c.moveTo(p[0], p[1]);
        }
        c.strokeStyle = arc;
        if (main) {
          c.globalAlpha = .065;
          c.lineWidth = 14 * scale; c.stroke();
          c.globalAlpha = .16;
          c.lineWidth = 4 * scale; c.stroke();
        }
        c.globalAlpha = main ? .85 : .22;
        c.lineWidth = main ? 1.2 : .65;
        c.stroke();
        c.globalAlpha = 1;
        if (main) {
          const p = point(start, ring, tilt, Math.sin(start * 3 + i + t) * .018);
          flare(p[0], p[1], unit * .093, [ice, violet, gold][i], .92);
        }
      }
      for (const s of dust) {
        const a = s.a + phase * s.speed;
        const p = point(a, s.r, pitch, s.elevation * (1.2 + Math.sin(a * 3 + t)));
        c.fillStyle = 'rgba(' + s.color + ',' + (.36 + Math.cos(a) * .25) + ')';
        c.fillRect(p[0], p[1], s.size, s.size);
      }
      glow(-radius * .88, 0, unit * .68, unit * .28, violet, .28);
      glow(radius * .88, 0, unit * .62, unit * .25, ice, .21);
      c.restore();
      if (t > 2.26 && t < 3.28) {
        const u = (t - 2.26) / 1.02;
        c.strokeStyle = 'rgba(138,222,255,' + (1 - u) * .4 + ')';
        c.lineWidth = 1.6;
        c.beginPath();
        c.arc(0, 0, (1 - (1 - u) ** 2) * Math.hypot(w, h) * .58, 0, TAU);
        c.stroke();
      }
      const fire = (1 - smooth(2.24, 2.6, t)) * (.45 + pinch * .45);
      flare(0, 0, unit * (.62 + pinch * .64), ice, fire);
      glow(0, 0, unit * 2, unit * .64, '187,213,255', flash * .79);
      c.globalCompositeOperation = 'source-over';
      glow(0, 0, unit * .89, unit * .41, '1,4,18', reveal * .98);
      label.style.opacity = String(smooth(2.39, 2.96, t));
      label.style.transform = 'translate(-50%, -50%) scale(' + (.77 + .23 * settle + coast * .025) + ')';
    }
    return draw;
  }

  function launch(manual) {
    const parent = document.body || document.documentElement;
    if (!parent) return;
    const motion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
    if (motion && motion.matches) return;
    if (!manual) {
      try {
        const prefs = JSON.parse(localStorage.getItem('dsh-up-t:prefs'));
        if (prefs && prefs.boot === false) return;
      } catch { /* A damaged preference should not block the app. */ }
      try { if (sessionStorage.getItem(KEY) === '1') return; } catch {}
    }
    try { sessionStorage.setItem(KEY, '1'); } catch {}
    if (active) active();
    const overlay = document.createElement('div');
    overlay.id = 'dsh-up-t-boot';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483646;overflow:hidden;isolation:isolate;background:#02040d;pointer-events:auto;-webkit-app-region:no-drag;user-select:none';
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'display:block;width:100%;height:100%';
    const label = document.createElement('div');
    label.id = 'dsh-up-t-boot-title';
    label.style.cssText = 'position:absolute;left:50%;top:50%;opacity:0;color:#f4faff;text-align:center;white-space:nowrap;font:600 64px/1 "Segoe UI",system-ui,sans-serif;letter-spacing:-.055em;text-shadow:0 0 .34em #428cff85,0 0 1em #558cff60';
    label.textContent = 'DeepSeek';
    const sub = document.createElement('div');
    sub.textContent = 'HARNESS';
    sub.style.cssText = 'display:flex;align-items:center;justify-content:center;gap:1.2em;color:#b9dcff;font-weight:500;font-size:.19em;line-height:1.3;letter-spacing:.59em;margin-top:1.4em';
    for (const mirror of [false, true]) {
      const rule = document.createElement('span');
      rule.style.cssText = 'width:3.8em;height:1px;background:linear-gradient(to right,transparent,#8fd6ff);transform:scaleX(' + (mirror ? -1 : 1) + ')';
      if (mirror) sub.appendChild(rule); else sub.insertBefore(rule, sub.firstChild);
    }
    label.appendChild(sub);
    overlay.appendChild(canvas);
    overlay.appendChild(label);
    let frame, watchdog;
    function close() {
      if (active !== close) return;
      active = null;
      window.cancelAnimationFrame(frame);
      clearTimeout(watchdog);
      window.removeEventListener('keydown', skip, true);
      window.removeEventListener('pagehide', close);
      motion?.removeEventListener?.('change', close);
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
    }
    function skip(event) {
      event.preventDefault();
      event.stopPropagation();
      close();
    }
    active = close;
    try {
      const draw = scene(canvas, label);
      const start = performance.now();
      function tick(now) {
        if (active !== close) return;
        const ms = Math.max(0, now - start);
        if (ms >= DURATION) return close();
        try {
          draw(ms / 1000);
          overlay.style.opacity = String(1 - smooth(DURATION - 630, DURATION, ms));
          frame = window.requestAnimationFrame(tick);
        } catch { close(); }
      }
      parent.appendChild(overlay);
      overlay.addEventListener('pointerdown', skip);
      window.addEventListener('keydown', skip, true);
      window.addEventListener('pagehide', close);
      motion?.addEventListener?.('change', close);
      watchdog = setTimeout(close, DURATION + 200);
      tick(start);
    } catch { close(); }
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => launch(false), { once: true });
  } else launch(false);
  window.addEventListener('dsh-up-t:replay', () => launch(true));
})();
