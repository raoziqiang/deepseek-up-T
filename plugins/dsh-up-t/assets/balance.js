// Browser-only controls. Credentials stay in the host process.
(function () {
  'use strict';
  if (window.__DSH_UP_T_BALANCE__) return;
  const POS_KEY = 'dsh-up-t:balance:pos';
  const PIN_KEY = 'dsh-up-t:balance:pin';
  const HIDDEN_KEY = 'dsh-up-t:balance:hidden';
  const PREF_KEY = 'dsh-up-t:prefs';
  const get = k => { try { return localStorage.getItem(k); } catch { return null; } };
  const set = (k, v) => { try { localStorage.setItem(k, v); return true; } catch { return false; } };
  const read = k => { try { return JSON.parse(get(k)); } catch { return null; } };
  const css = `
    :host{all:initial;color-scheme:dark}
    .w{position:fixed;z-index:2147483010;-webkit-app-region:no-drag;
      font:13px/1.45 "Segoe UI","Microsoft YaHei UI",sans-serif;color:#edf4ff;
      --tint:#91ddff;--muted:#a3afc4;--edge:#a3bbec22;
      font-variant-numeric:tabular-nums;user-select:none;-webkit-user-select:none;}
    .w *{box-sizing:border-box}
    .w [hidden]{display:none!important}
    .w :is(button,input,select):focus-visible{outline:2px solid var(--tint);outline-offset:2px}
    .w button{cursor:pointer}
    .pill,.icon,.mode,.row,.preview{appearance:none;border:0;padding:0;color:inherit;font:inherit;background:none}
    .pill,.panel{background:radial-gradient(ellipse 90% 190px at 8% 0,#20568055,transparent),
      linear-gradient(135deg,#172134fa,#101520fa 70%);border:1px solid #c9dfff32;
      box-shadow:0 8px 30px #04081940,inset 0 1px #ffffff0b;backdrop-filter:blur(16px)}
    .pill{display:flex;align-items:center;gap:7px;min-height:33px;max-width:min(258px,96vw);
      padding:5px 12px 5px 8px;border-radius:20px;touch-action:none;font-size:12px;font-weight:550}
    .pill:hover,.icon:hover,.preview:hover{color:white;border-color:#94d9fe80;background-color:#7dbfff20}
    .pill strong{color:var(--tint);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
    .label{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:114px}
    .mark{display:block;color:#9ee5ff;flex:none;filter:drop-shadow(0 0 5px #4ab9ff60)}
    .panel{width:min(360px,calc(100vw - 8px));display:flex;flex-direction:column;
      border-radius:19px;overflow:hidden;animation:dsh-in .2s ease-out}
    .top,.switcher,.line,.row,.actions,.brand{display:flex;align-items:center}
    .top{padding:14px 15px 12px 17px;justify-content:space-between;cursor:grab;touch-action:none}
    .brand{gap:9px;font-size:15px;font-weight:600;letter-spacing:.02em}
    .actions{gap:5px}
    .icon{border-radius:8px;display:grid;place-items:center;width:28px;height:28px;color:#c1d0e5}
    .switcher{margin:0 15px 6px;padding:3px;background:#060b175e;border:1px solid var(--edge);border-radius:11px}
    .mode{flex:1;border-radius:8px;padding:6px 0;color:#aab9ce;font-weight:500}
    .mode[aria-pressed=true]{background:#344a64aa;box-shadow:0 1px 5px #0002;color:#cfedff}
    .scroll{padding:9px 15px 16px;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;
      scrollbar-color:#3a4d67 transparent;min-height:0}
    .line{justify-content:space-between;gap:6px;font-size:11px;color:var(--muted)}
    .led{display:inline-block;height:6px;width:6px;background:#78eac0;border-radius:50%;margin-right:6px}
    [data-state=failed] .led,[data-old=true] .led{background:#ffc371}
    [data-state=busy] .refresh svg{animation:dsh-spin 1s linear infinite}
    .row{margin-top:9px;width:100%;border-radius:13px;background:#ccdaff08;border:1px solid var(--edge);
      text-align:left;align-items:flex-start;gap:10px;padding:12px;cursor:pointer}
    .row:hover{background:#99caff12}
    .row.pinned{background:linear-gradient(115deg,#266e9838,#2b33504d);border-color:#74cbff56}
    .data{flex:1;min-width:0;overflow-wrap:anywhere}
    .name{font-weight:600;display:flex;align-items:center;gap:7px;color:#d6e6fa}
    .money{color:#fbfdff;font-size:21px;font-weight:600;letter-spacing:-.02em}
    .unit{font-size:12px;color:#b4c7dd;font-weight:400;margin-left:5px}
    .note{color:var(--muted);font-size:11px;line-height:1.6}
    .warn{color:#ffc487}.pin{color:#72849d}.pinned .pin{color:#9de2ff}
    [data-alert=low] :is(strong,.money),[data-alert=low] .warn{color:#ffd18b}
    [data-alert=empty] :is(strong,.money,.warn){color:#ffaaa6}
    [data-alert=low]{border-color:#f3b75c88!important}
    [data-alert=empty]{border-color:#ff837b99!important}
    .bar{background:#0b1225;border-radius:5px;height:4px;overflow:hidden;margin:6px 0}
    .bar i{display:block;height:100%;background:linear-gradient(90deg,#7194ff,#81e8fc)}
    .rest{margin-top:13px;color:var(--muted);font-size:12px}.rest summary{cursor:pointer;padding:4px}
    .other{display:flex;justify-content:space-between;gap:10px;overflow-wrap:anywhere;padding:9px 2px;border-bottom:1px solid var(--edge)}
    .other span:last-child{text-align:right;max-width:62%}
    .preview{border-radius:8px;border:1px solid #82bbdc44;padding:5px 10px;color:var(--tint);font-size:12px}
    .boot{padding-bottom:13px;margin-bottom:13px;border-bottom:1px solid var(--edge);font-size:13px;color:inherit}
    .boot input{accent-color:#85d7ff;vertical-align:middle;margin:0 7px 1px 0}
    .drag .top,.drag .pill{cursor:grabbing}
    @keyframes dsh-spin{to{transform:rotate(360deg)}} @keyframes dsh-in{from{opacity:0;transform:translateY(-4px)}}
    @media(prefers-reduced-motion:reduce){.w *{animation:none!important}}
  `;
  const orbit = '<svg class="mark" aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.45"><circle cx="12" cy="12" r="7.7"/><ellipse cx="12" cy="12" rx="12" ry="3.8" transform="rotate(-32 12 12)"/><circle cx="19" cy="6" r="1.6" fill="currentColor"/></svg>';
  const icon = d => '<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="1.7"><path d="' + d + '"/></svg>';
  function add(parent, tag, cls, text) {
    const node = document.createElement(tag);
    node.className = cls;
    if (text != null) node.textContent = text;
    parent.appendChild(node);
    return node;
  }
  function amount(v) {
    return Number.isFinite(v.remaining) ? v.remaining.toLocaleString('zh-CN', {
      minimumFractionDigits: /^(USD|CNY|EUR)$/i.test(v.unit) ? 2 : 0,
      maximumFractionDigits: Math.abs(v.remaining) < 0.01 ? 6 : 4,
    }) : '—';
  }
  function time(s) {
    const d = new Date(s);
    return s && Number.isFinite(+d) ? d.toLocaleTimeString('zh-CN', {hour12:false}) : '—';
  }
  function watchQuotas(onData, onState) {
    var stopped = false, inFlight = null, ticker = null;
    var lastPoll = 0, lastManual = 0;
    var controller = null, timeoutId = 0;

    function emit(s) {
      if (!stopped && typeof onState === "function") {
        try { onState(s); } catch (e) {}
      }
    }
    function clearTicker() {
      if (ticker) { clearTimeout(ticker); ticker = null; }
    }
    function load(manual) {
      if (stopped) return Promise.resolve(false);
      if (inFlight) return inFlight;
      if (manual) {
        var now = Date.now();
        if (now - lastManual < 10000) {
          emit("cooldown");
          return Promise.resolve(false);
        }
        lastManual = now;
      }

      lastPoll = Date.now();
      clearTicker();
      emit("busy");
      controller = new AbortController();
      timeoutId = setTimeout(function () { controller.abort(); }, 15000);

      inFlight = fetch("/dsh-up-t/quotas.json" + (manual ? "?refresh=1" : ""), {
        cache: "no-store",
        redirect: "error",
        signal: controller.signal
      })
        .then(function (r) {
          if (!r.ok) throw Error("HTTP " + r.status);
          return r.json();
        })
        .then(function (v) {
          if (!v || !Array.isArray(v.providers)) throw Error("Invalid payload");
          var snapshot = {
            providers: v.providers,
            updatedAt: v.updatedAt ?? null
          };
          if (!stopped) {
            onData(snapshot);
            emit("ready");
          }
          return true;
        })
        .catch(function () {
          if (!stopped) emit("failed");
          return false;
        })
        .then(function (ok) {
          clearTimeout(timeoutId);
          controller = null;
          inFlight = null;
          startTicker();
          return ok;
        });

      return inFlight;
    }
    function startTicker() {
      clearTicker();
      if (!stopped && !document.hidden && !inFlight)
        ticker = setTimeout(function () { load(false); }, 60000);
    }
    function onFocus() {
      if (!document.hidden && Date.now() - lastPoll >= 60000) load(false);
    }
    function onVisibility() {
      startTicker();
      onFocus();
    }
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    startTicker();
    if (!document.hidden) load(false);

    return {
      refresh: function () { return load(true); },
      stop: function () {
        stopped = true;
        clearTicker();
        clearTimeout(timeoutId);
        if (controller) controller.abort();
        document.removeEventListener("visibilitychange", onVisibility);
        window.removeEventListener("focus", onFocus);
      }
    };
  }
  function mount() {
    if (window.__DSH_UP_T_BALANCE__) return;
    const host = document.createElement('div');
    host.setAttribute('data-dsh-up-t','balance');
    const shadow = host.attachShadow({mode:'open'});
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      shadow.adoptedStyleSheets = [sheet];
    } catch { add(shadow,'style','',css); }
    const w = add(shadow, 'div', 'w');
    w.innerHTML = `
      <button class="pill" aria-label="打开额度与外观" aria-expanded="false" title="额度与外观 · 可拖动 · Alt+Shift+B">
        ${orbit}<span class="label">API 额度</span><strong>···</strong>
      </button>
      <section class="panel" aria-label="额度与外观" hidden>
        <div class="top">
          <div class="brand">${orbit}额度与外观</div>
          <div class="actions">
            <button class="icon refresh" aria-label="刷新额度" title="刷新额度">${icon('M20 11a8 8 0 1 0-2.3 6M20 4v7h-7')}</button>
            <button class="icon close" aria-label="收起" title="收起">${icon('M5 12h14')}</button>
          </div>
        </div>
        <div class="switcher">
          <button class="mode quota" aria-pressed="true">API 额度</button>
          <button class="mode look" aria-pressed="false">外观</button>
        </div>
        <div class="scroll credit">
          <div class="line"><span><i class="led"></i><span class="state" role="status">读取中…</span></span><span>每分钟更新</span></div>
          <div class="list"></div>
          <details class="rest" hidden><summary></summary><div></div></details>
        </div>
        <div class="scroll theme" hidden>
          <div class="line boot"><label><input type="checkbox">深空启动动画</label><button class="preview">播放预览</button></div>
          <div class="settings"></div>
        </div>
      </section>`;
    const q = s => w.querySelector(s);
    const pill = q('.pill'), panel = q('.panel'), list = q('.list'), rest = q('.rest');
    const boot = q('.boot input');
    boot.checked = read(PREF_KEY)?.boot !== false;
    boot.onchange = () => {
      if (!set(PREF_KEY, JSON.stringify({...read(PREF_KEY), boot:boot.checked}))) {
        boot.checked = !boot.checked;
        q('.preview').textContent = '保存失败';
      }
    };
    q('.preview').onclick = () => window.dispatchEvent(new CustomEvent('dsh-up-t:replay'));
    (document.body || document.documentElement).appendChild(host);

    let pinned = get(PIN_KEY), last, state = 'busy', cooldown, mounted = false;
    function updateState(s) {
      clearTimeout(cooldown);
      if (s === 'cooldown') {
        q('.state').textContent = '请间隔 10 秒再刷新';
        cooldown = setTimeout(() => updateState(state), 2000);
        return;
      }
      state = w.dataset.state = s;
      q('.refresh').disabled = s === 'busy';
      const failed = s === 'failed';
      const stale = last?.providers.some(p => p.status === 'stale');
      q('.state').textContent = failed ? (last?.updatedAt ? '更新失败 · 上次读数' : '额度暂时不可用') :
        s === 'busy' ? '更新中…' : !last?.updatedAt ? '暂无额度读数' :
        (stale ? '含上次读数 · ' : '更新于 ') + time(last.updatedAt);
      w.dataset.old = String(!!stale || !last?.updatedAt);
      if (failed && !last) q('.pill strong').textContent = '—';
      if (last) pillText();
    }
    function selected() {
      const visible = last.providers.filter(p => p.balances?.length);
      return visible.find(p => p.id === pinned) || visible.find(p => p.status === 'ok') || visible[0];
    }
    function warning(p) {
      if (p?.available === false) return '余额不足';
      return p?.isLow ? '余额偏低' : '';
    }
    function markBalance(el, p) {
      el.dataset.alert = p?.available === false ? 'empty' : p?.isLow ? 'low' : '';
    }
    function pillText() {
      const p = selected();
      const value = p?.balances[0];
      const old = state === 'failed' || p?.status === 'stale';
      q('.label').textContent = p?.name || 'API 额度';
      markBalance(pill, p);
      q('.pill strong').textContent = value
        ? [old ? '旧' : '', warning(p), amount(value), value.unit].filter(Boolean).join(' ') : '—';
      pill.title = '额度与外观 · Alt+Shift+B' + (p ? '\n' + p.name + ' · ' + time(p.updatedAt) : '');
      pill.setAttribute('aria-label', '打开额度与外观 ' + pill.textContent.trim());
      place();
    }
    function render(snapshot) {
      last = snapshot;
      const selectedId = selected()?.id;
      const remainder = rest.querySelector('div');
      const previousId = shadow.activeElement?.dataset.provider;
      list.replaceChildren();
      remainder.replaceChildren();
      const statusText = { error:'查询失败', stale:'上次读数', unsupported:'未提供额度接口', unconfigured:'未配置' };
      for (const p of last.providers) {
        if (!p.balances?.length) {
          const other = add(remainder, 'div', 'other');
          add(other, 'span', '', p.name);
          add(other, 'span', p.status === 'error' ? 'warn' : '', p.message || statusText[p.status] || '暂无数据');
          continue;
        }
        const active = p.id === selectedId;
        const row = add(list,'button','row' + (active ? ' pinned' : ''));
        markBalance(row, p);
        row.dataset.provider = p.id;
        row.setAttribute('aria-pressed',String(active));
        row.title = active ? '当前悬浮显示' : '点击固定到悬浮按钮';
        row.onclick = () => {
          pinned = p.id; set(PIN_KEY, p.id);
          render(last);
        };
        const data = add(row,'div','data');
        add(data, 'div', 'name', p.name);
        for (const b of p.balances) {
          const money = add(data, 'div', 'money', amount(b));
          add(money,'span','unit', b.unit + (b.label ? ' · ' + b.label : ''));
          if (Number.isFinite(b.total) && b.total > 0 && Number.isFinite(b.remaining)) {
            const progress = add(data, 'div', 'bar');
            add(progress, 'i', '').style.width = Math.min(100, Math.max(0, 100*b.remaining/b.total)) + '%';
            add(data,'div','note','总额度 ' + amount({...b,remaining:b.total}) + ' ' + b.unit);
          }
        }
        const alert = warning(p);
        const threshold = p.isLow && p.available !== false && Number.isFinite(p.low)
          ? '提醒阈值 ' + p.low + ' ' + p.balances[0].unit : '';
        const detail = [alert, threshold, statusText[p.status], p.message, time(p.updatedAt)].filter(Boolean).join(' · ');
        add(data,'div','note' + (p.status === 'ok' && !p.message && !alert ? '' : ' warn'), detail);
        add(row, 'span', 'pin').innerHTML = icon('M15 4l5 5-3 1-4 5v4l-8-8h4l5-4 1-3ZM4 20l5-5');
        if (previousId === p.id) row.focus({preventScroll:true});
      }
      rest.hidden = !remainder.childElementCount;
      rest.querySelector('summary').textContent = '其他接口（' + remainder.childElementCount + '）';
      if (!list.childElementCount) {
        add(list,'p','note',last.providers.length ? '暂无可用的余额读数。' : '未发现已配置的 API。');
        rest.open = true;
      } else if (list.childElementCount > 1) add(list,'p','note','点击卡片，将该额度固定到悬浮按钮。');
      pillText();
    }

    function topInset() {
      try {
        const o = navigator.windowControlsOverlay;
        if (o?.visible) {
          const r = o.getTitlebarAreaRect();
          if (Number.isFinite(r.height)) return Math.max(0, (r.y || 0) + r.height);
        }
      } catch { /* 普通浏览器没有原生标题栏 */ }
      return 0;
    }
    let pos = read(POS_KEY);
    if (!Number.isFinite(pos?.x) || !Number.isFinite(pos?.y)) pos = null;
    const toolbarSelector = '[data-plugin-toolbar]';
    let toolbar = document.querySelector(toolbarSelector);
    function place() {
      const top = topInset(), vw = window.innerWidth, vh = window.innerHeight;
      panel.style.maxHeight = Math.max(80, vh - top - 12) + 'px';
      const ww = w.offsetWidth, wh = w.offsetHeight;
      let x = pos ? pos.x : vw - ww - 20;
      let y = pos ? pos.y : Math.max(top + 12, 70);
      // The plugin manager mounts a sticky toolbar after navigation. Leave
      // its buttons clickable, without overwriting a user's saved position.
      if (!pos && toolbar?.isConnected && !toolbar.hidden) {
        const bar = toolbar.getBoundingClientRect();
        if (bar.width && bar.left < x + ww && bar.right > x && bar.top < y + wh && bar.bottom > y) {
          const left = bar.left - ww - 12;
          if (left >= vw / 2) x = left;
          else y = bar.bottom + 16;
        }
      }
      x = Math.min(Math.max(0, x), Math.max(0, vw - ww - 4));
      y = Math.min(Math.max(top, y), Math.max(top, vh - wh - 4));
      w.style.left = x + 'px';
      w.style.top = y + 'px';
      return {x,y};
    }
    function save(p) { pos = p; set(POS_KEY, JSON.stringify(p)); }
    function resetPos() { pos = null; set(POS_KEY,''); return place(); }
    function setMin(min) {
      panel.hidden = min;
      pill.hidden = !min;
      pill.setAttribute('aria-expanded', String(!min));
      place();
    }
    function tab(look) {
      q('.theme').hidden = !look;
      q('.credit').hidden = look;
      q('.look').setAttribute('aria-pressed',String(look));
      q('.quota').setAttribute('aria-pressed',String(!look));
      q('.refresh').hidden = look;
      if (look && !mounted) {
        try {
          window.__DSHAppearance.mount(q('.settings'));
          mounted = true;
        } catch { q('.settings').textContent = '外观组件未加载，请重启客户端。'; }
      }
      place();
    }
    q('.quota').onclick = () => tab(false);
    q('.look').onclick = () => tab(true);
    q('.close').onclick = () => {setMin(true); pill.focus();};
    let drag, moved = false;
    for (const handle of [pill, q('.top')]) {
      handle.onpointerdown = e => {
        if (e.button !== 0 || (handle !== pill && e.target.closest('button'))) return;
        moved = false;
        drag = {start:place(), x:e.clientX, y:e.clientY};
        handle.setPointerCapture(e.pointerId);
      };
      handle.onpointermove = e => {
        if (!drag) return;
        const x=e.clientX-drag.x, y=e.clientY-drag.y;
        if (!moved && Math.abs(x)+Math.abs(y) < 5) return;
        moved = true;
        w.classList.add('drag');
        pos = {x:drag.start.x+x,y:drag.start.y+y};
        place();
      };
      handle.onpointerup = handle.onlostpointercapture = () => {
        if (!drag) return;
        drag = null;
        w.classList.remove('drag');
        if (moved) save(place());
      };
    }
    pill.onclick = e => {
      if (moved && e.detail) return;
      setMin(false);
      q('.mode[aria-pressed=true]').focus({preventScroll:true});
    };
    pill.onkeydown = e => {
      if (!['ArrowUp','ArrowRight','ArrowDown','ArrowLeft'].includes(e.key)) return;
      e.preventDefault();
      const p = place(), d = e.shiftKey ? 20 : 5;
      p.x += e.key === 'ArrowLeft' ? -d : e.key === 'ArrowRight' ? d : 0;
      p.y += e.key === 'ArrowUp' ? -d : e.key === 'ArrowDown' ? d : 0;
      pos = p; save(place());
    };
    pill.oncontextmenu = event => {
      event.preventDefault();
      w.hidden = true; set(HIDDEN_KEY,'1');
    };
    w.addEventListener('keydown', e => {
      if (e.key === 'Escape' && !panel.hidden) {
        e.preventDefault(); e.stopPropagation(); setMin(true); pill.focus();
      }
    });
    window.addEventListener('keydown', e => {
      if (e.altKey && e.shiftKey && e.code === 'KeyB' && !e.repeat) {
        e.preventDefault();
        w.hidden = false; set(HIDDEN_KEY,'0');
        setMin(!panel.hidden);
        (panel.hidden ? pill : q('.mode[aria-pressed=true]')).focus();
      }
    });
    document.addEventListener('pointerdown', e => {
      if (!panel.hidden && !e.composedPath().includes(host)) setMin(true);
    }, true);
    window.addEventListener('resize',place);
    if (typeof ResizeObserver === 'function') {
      const layout = new ResizeObserver(place);
      layout.observe(w);
      if (toolbar) layout.observe(toolbar);
      const root = document.getElementById('root');
      if (root && typeof MutationObserver === 'function') {
        const navigation = new MutationObserver(changes => {
          if (toolbar?.isConnected) return;
          if (!toolbar && !changes.some(change => Array.from(change.addedNodes).some(node =>
            node.nodeType === 1 && (node.matches(toolbarSelector) || node.querySelector(toolbarSelector))))) return;
          if (toolbar) layout.unobserve(toolbar);
          toolbar = document.querySelector(toolbarSelector);
          if (toolbar) layout.observe(toolbar);
          place();
        });
        navigation.observe(root, { childList: true, subtree: true });
      }
    }
    const placed = place();
    if (pos && (placed.x !== pos.x || placed.y !== pos.y)) save(placed);
    if (get(HIDDEN_KEY) === '1') w.hidden = true;
    const watcher = watchQuotas(render, updateState);
    q('.refresh').onclick = watcher.refresh;
    pill.ondblclick = watcher.refresh;
    window.addEventListener('beforeunload', watcher.stop, {once:true});
    window.__DSH_UP_T_BALANCE__ = {
      el:w, host, refresh:watcher.refresh, setMin, resetPos: resetPos, topInset, last:() => last,
    };
  }
  function init() {
    try { mount(); } catch (e) { console.warn('[dsh-up-t] panel unavailable',e); }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded',init,{once:true});
  else init();
}());
