// Host-only appearance overrides. The settings UI is mounted inside the launcher shadow root.
(function () {
  'use strict';
  if (window.__DSHAppearance) return;
  const key = 'dsh-up-t.appearance.v1';
  const backgrounds = {
    original: ['原版', 'linear-gradient(130deg,#434857,#222631)'],
    aurora: ['极光', 'radial-gradient(ellipse at 85% -15%,#83ffd7,transparent 53%),radial-gradient(ellipse at 30% 75%,#5143c8,transparent 65%),linear-gradient(145deg,#0b2449,#041221)'],
    dawn: ['晨光', 'radial-gradient(circle at 70% 66%,#fff5ba 0 8%,transparent 9%),linear-gradient(160deg,#52599d 3%,#f19793 52%,#ffce91 72%,#8c5974 91%)'],
    lake: ['松湖', 'linear-gradient(158deg,transparent 55%,#146161 56% 68%,transparent 69%),linear-gradient(213deg,transparent 48%,#366465 49% 62%,#77bcac 63%),linear-gradient(#67c2cf,#daf4e9)'],
  };
  const fonts = {
    original: ['跟随原版', ''],
    yahei: ['微软雅黑', '"Microsoft YaHei", sans-serif'],
    song: ['宋体', '"SimSun", "Songti SC", serif'],
    mono: ['等宽', 'Consolas, "Cascadia Mono", monospace'],
    custom: ['自定义本机字体', ''],
  };
  const fits = { cover: '铺满', contain: '完整显示', stretch: '拉伸' };
  const defaults = { bg: 'original', image: '', mask: 60, fit: 'cover', font: 'original', name: '', size: 0 };
  const fontOK = s => typeof s === 'string' && /^[\p{L}\p{M}\p{N} _-]{1,64}$/u.test(s) && !!s.trim();
  const imageOK = s => typeof s === 'string' && s.length < 2400000 &&
    /^data:image\/(?:webp|png);base64,[a-zA-Z0-9+/]+={0,2}$/.test(s);
  const number = (value, min, max, fallback) =>
    Number.isInteger(value) && value >= min && value <= max ? value : fallback;
  function load() {
    try {
      const data = JSON.parse(localStorage.getItem(key));
      if (!data) return { ...defaults };
      const image = imageOK(data.image) ? data.image : '';
      const name = fontOK(data.name) ? data.name : '';
      return {
        bg: Object.hasOwn(backgrounds, data.bg) || (data.bg === 'photo' && image) ? data.bg : 'original',
        image, mask: number(data.mask, 0, 95, defaults.mask), name,
        fit: Object.hasOwn(fits, data.fit) ? data.fit : defaults.fit,
        font: Object.hasOwn(fonts, data.font) && (data.font !== 'custom' || name) ? data.font : 'original',
        size: number(data.size, 10, 22, 0),
      };
    } catch { return { ...defaults }; }
  }
  let state = load();
  const style = document.createElement('style');
  style.id = 'dsh-up-t-appearance';
  (document.head || document.documentElement).appendChild(style);

  // A single viewport-fixed image sits behind the shell. Only the layout
  // surfaces become transparent. Keep menus, editors, code, and tool output
  // opaque, and keep the shell's native title-bar hit targets intact.
  const shellCSS = `
    html body #root,
    html body #root [data-sidebar-drawer] [class$="_sidebarCol"],
    html body [data-shortcut-modal="settings"][role="dialog"] {
      background-color:var(--dsw-alias-bg-base,#fff)!important;
      background-image:linear-gradient(var(--upt-veil),var(--upt-veil)),var(--upt-wall)!important;
      background-size:100% 100%,var(--upt-fit)!important;
      background-position:center!important;
      background-repeat:no-repeat!important;
      background-attachment:fixed!important;
    }
    html body #root :is(
      [class*="_frame"]:has(> [data-shell-overlay]),
      [class*="_frame"]:has(> [class$="_centerCol"]),
      [class$="_centerCol"], [class$="_mainPanel"], [data-global-panel],
      [data-global-panel] > :is(main,section,div), [data-global-panel] [class$="_page"],
      [data-rightbar-col], [class$="_rightbarCol"], [data-shell-bottom],
      [data-rightbar-col] [class$="_navigator"],
      [data-rightbar-col] [class*="_tabHost"]:not([class*="_float"]),
      [data-rightbar-col] [class$="_emptyTabHost"],
      [class$="_root"]:is([data-phase="hero"],[data-phase="active"],[data-phase="settling"]),
      [class$="_composerSeat"]
    ) { background:transparent!important }
    html body #root [class*="_frame"]:has(> [data-shell-overlay])::before,
    html body #root [class$="_sidebarCol"],
    html body #root [data-shell-bottom],
    html body #root [data-rightbar-col] {
      background:color-mix(in srgb,var(--dsw-specific-sidebar-fill,#edf2fa) 13%,transparent)!important;
    }
    html body #root [class$="_sidebarCol"] [class*="_root"]:has([data-sidebar-scrollport]),
    html body #root [class$="_sidebarCol"] > [class*="_root"],
    html body #root [class$="_sidebarCol"] [class$="_scrollFade"] {
      background:transparent!important;
    }
    html body #root [data-sidebar-drawer] [class$="_sidebarCol"],
    html body [data-shortcut-modal="settings"][role="dialog"] {
      --upt-veil:color-mix(in srgb,var(--dsw-alias-bg-base,#fff) var(--upt-panel-tint),transparent);
    }
    html body #root [data-global-panel] [class$="_detail"],
    html body #root [data-global-panel] [class$="_saveFooter"],
    html body #root [data-plugin-bar][data-natural]::before {
      background:color-mix(in srgb,var(--dsw-alias-bg-base,#fff) 38%,transparent)!important;
      backdrop-filter:blur(14px);
    }
  `;

  let appliedImage;
  function paint() {
    const { bg, image, mask, fit, font, name, size } = state;
    const layer = bg === 'photo' ? 'url("' + image + '")' : backgrounds[bg][1];
    const family = font === 'custom' ? '"' + name + '", sans-serif' : fonts[font][1];
    // Let DSH resolve text metrics and preserve its independent icon, code and terminal fonts.
    const vars = (family ? '--dsh-font-family-text:' + family + '!important;' : '') +
      (size ? '--dsh-content-font-size:' + size + 'px!important;' : '');
    const fitSize = bg !== 'photo' ? 'cover' : fit === 'stretch' ? '100% 100%' : fit;
    const wall = bg === 'original' ? '' : '--upt-fit:' + fitSize + ';' +
      '--upt-panel-tint:' + Math.max(65, mask) + '%;' +
      '--upt-veil:color-mix(in srgb,var(--dsw-alias-bg-base,#fff) ' + mask + '%,transparent);';
    const rules = vars + wall;
    // Keep the large raster in a separate rule while dragging a slider.
    const liveRule = bg === 'photo' && appliedImage === image && style.sheet?.cssRules?.[0];
    if (liveRule) liveRule.style.cssText = rules;
    else {
      style.textContent = (rules ? 'html body{' + rules + '}' : '') +
        (wall ? 'html body{--upt-wall:' + layer + ';}' + shellCSS : '');
      appliedImage = bg === 'photo' ? image : undefined;
    }
    return { family, layer, fitSize };
  }
  paint();

  // Decode locally and persist only a resized raster, never an external URL or the original file.
  const types = ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif', 'image/bmp'];
  async function photo(file) {
    if (!types.includes(file.type) || !file.size || file.size > 20 * 1024 * 1024)
      throw Error('请选择 20 MB 以内的 JPG、PNG、WebP、AVIF、GIF 或 BMP 图片。');
    let bitmap;
    try { bitmap = await createImageBitmap(file); }
    catch { throw Error('无法解码这张图片，请换一张有效的图片。'); }
    try {
      if (!bitmap.width || !bitmap.height || bitmap.width * bitmap.height > 64_000_000)
        throw Error('图片尺寸过大，请先缩小图片。');
      const canvas = document.createElement('canvas');
      for (const [side, quality] of [[3840, .88], [2560, .82], [1920, .76], [1440, .7]]) {
        const ratio = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * ratio));
        canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
        canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
        const data = canvas.toDataURL('image/webp', quality);
        if (imageOK(data)) return data;
      }
      throw Error('图片处理后仍然过大，请换一张图片。');
    } finally { bitmap.close(); }
  }

  const css = `
    .upt-look{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;font:13px/1.5 "Microsoft YaHei",sans-serif;color:#f4f7ff;min-width:0}
    .upt-look .line{display:flex;align-items:center;justify-content:space-between;gap:8px;color:#dbe5f4;font-size:13px}
    .upt-look .grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:7px}
    .upt-look :is(button,select,input){font:inherit;color:inherit;min-width:0;box-sizing:border-box}
    .upt-look :is(button,select,input[type=text],input[type=url]){background:#1e2737;border:1px solid #ffffff24;border-radius:9px;padding:7px 10px}
    .upt-look :is(button,select,input[type=range]){cursor:pointer}
    .upt-look button:hover{background:#303e55}
    .upt-look button[aria-pressed=true]{border-color:#64ddff;color:#91e9ff;background:#183848}
    .upt-look button.tile{padding:4px;font-size:12px}
    .upt-look .tile span{display:block;border-radius:6px;height:38px;background-size:cover;margin-bottom:4px}
    .upt-look button.reset{color:#91dcff;border:0;background:none;padding:4px 0;font-size:12px;font-weight:400}
    .upt-look button.reset:hover{color:#d5f3ff;text-decoration:underline}
    .upt-look .import{display:grid;grid-template-columns:minmax(0,1fr);gap:8px;min-width:0}
    .upt-look .local{display:flex;align-items:center;gap:10px;text-align:left;border:1px dashed #82bbdc70;background:#142536;padding:9px 10px}
    .upt-look .local:hover,.upt-look .import[data-over] .local{background:#163c53;border-color:#7edaff}
    .upt-look .thumb{display:grid;place-items:center;color:#a6e9ff;font:22px/1 system-ui;flex:none;width:44px;height:38px;border-radius:6px;background:#243f55 center/cover no-repeat}
    .upt-look .hint{font-size:11px;color:#b4c6d9;margin-top:1px}
    .upt-look .url{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:7px}
    .upt-look .url input{width:100%;background:#0c1522;padding-inline:9px}
    .upt-look .url input::placeholder{color:#a3b1c4}
    .upt-look .url button{background:#1f4960;border-color:#467992;color:#b8f3ff;white-space:nowrap;padding-inline:14px}
    .upt-look .url button:hover{background:#275974}
    .upt-look .note{overflow-wrap:anywhere}
    .upt-look .saved{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
    .upt-look .saved button:first-child{padding:4px 9px}
    .upt-look .title{font-size:14px;font-weight:600;color:#f4f7ff}
    .upt-look input[type=range]{accent-color:#65dafa;width:100%;flex:1}
    .upt-look output{color:#8ce7ff;min-width:44px;text-align:right;font-variant-numeric:tabular-nums}
    .upt-look .preview{border-radius:10px;padding:14px;line-height:1.6;overflow-wrap:anywhere;background-position:center;background-size:cover;box-shadow:inset 0 0 0 1px #ffffff19}
    .upt-look .note{color:#a2b1c5;font-size:12px}
    .upt-look .error{color:#ffb2a2}
    .upt-look [hidden]{display:none!important}
    .upt-look :focus-visible{outline:2px solid #89eaff;outline-offset:2px}`;

  function mount(container) {
    const root = document.createElement('div');
    root.className = 'upt-look';
    container.replaceChildren(root);
    function add(parent, tag, text, cls) {
      const el = document.createElement(tag);
      if (cls) el.className = cls;
      if (text) el.textContent = text;
      parent.appendChild(el);
      return el;
    }
    function button(parent, text, action, cls) {
      const el = add(parent, 'button', text, cls);
      el.type = 'button';
      el.onclick = action;
      return el;
    }
    function line(title) {
      const el = add(root, 'div', '', 'line');
      add(el, 'span', title);
      return el;
    }
    function range(label, field, min, max) {
      const row = line(label);
      const slider = add(row, 'input');
      slider.type = 'range';
      slider.min = min;
      slider.max = max;
      slider.setAttribute('aria-label', label);
      slider.oninput = () => update({ [field]: Number(slider.value) });
      const out = add(row, 'output');
      return { slider, out };
    }
    add(root, 'style', css);
    const heading = line('全局背景');
    heading.className = 'line title';
    button(heading, '恢复原版', () => update({ bg: 'original', mask: defaults.mask, fit: defaults.fit }), 'reset');
    const grid = add(root, 'div', '', 'grid');
    const tiles = Object.entries(backgrounds).map(([id, [label, gradient]]) => {
      const el = button(grid, '', () => update({ bg: id }), 'tile');
      add(el, 'span').style.backgroundImage = gradient;
      add(el, 'div', label);
      return [id, el];
    });
    const file = add(root, 'input');
    file.type = 'file';
    file.accept = types.join(',');
    file.hidden = true;
    const upload = add(root, 'div', '', 'import');
    const local = button(upload, '', () => file.click(), 'local');
    local.setAttribute('aria-label', '选择本地图片');
    const thumb = add(local, 'span', '＋', 'thumb');
    thumb.setAttribute('aria-hidden', 'true');
    const caption = add(local, 'span');
    const pick = add(caption, 'div', '选择本地图片');
    add(caption, 'div', '支持拖放或粘贴图片，最大 20 MB', 'hint');
    const remote = add(upload, 'div', '', 'url');
    const url = add(remote, 'input');
    url.type = 'url';
    url.placeholder = '粘贴 HTTPS 图片直链';
    url.setAttribute('aria-label', '图片网址');
    url.autocomplete = 'off';
    url.spellcheck = false;
    url.maxLength = 4096;
    const download = button(remote, '导入', importURL);
    const note = add(upload, 'div', '', 'note');
    note.setAttribute('role', 'status');
    const saved = add(upload, 'div', '', 'saved');
    const use = button(saved, '使用照片', () => update({ bg: 'photo' }));
    const undo = button(saved, '撤销导入', () => {
      if (previous && update(previous)) status('已恢复导入前的背景。');
    }, 'reset');
    button(saved, '清除图片', () => update({ image: '', bg: state.bg === 'photo' ? 'original' : state.bg }), 'reset');
    const sizing = line('图片适配');
    const fit = add(sizing, 'select');
    fit.setAttribute('aria-label', '图片适配');
    for (const [id, label] of Object.entries(fits)) add(fit, 'option', label).value = id;
    fit.onchange = () => update({ fit: fit.value });
    const mask = range('遮罩浓度', 'mask', 0, 95);
    const font = add(line('正文字体'), 'select');
    font.setAttribute('aria-label', '正文字体');
    for (const [id, [label]] of Object.entries(fonts)) add(font, 'option', label).value = id;
    const name = add(root, 'input');
    name.type = 'text';
    name.placeholder = '输入已安装的字体名称';
    name.maxLength = 64;
    name.setAttribute('aria-label', '本机字体名');
    const size = range('正文字号', 'size', 10, 22);
    const preview = add(root, 'div', '预览 · 星河与远方  Aa 123', 'preview');
    button(root, '还原全部外观', () => update({ ...defaults }, true));
    let pending = null, previous = null, displayedImage, previewLayer;

    function status(text, error) {
      note.className = error ? 'note error' : 'note';
      note.textContent = text;
    }
    function render() {
      const { family, layer, fitSize } = paint();
      for (const [id, tile] of tiles) tile.setAttribute('aria-pressed', String(id === state.bg));
      saved.hidden = !state.image;
      undo.hidden = !previous;
      sizing.hidden = state.bg !== 'photo';
      fit.value = state.fit;
      if (displayedImage !== state.image) {
        displayedImage = state.image;
        thumb.textContent = state.image ? '' : '＋';
        thumb.style.backgroundImage = state.image ? 'url("' + state.image + '")' : '';
      }
      pick.textContent = state.image ? '更换本地图片' : '选择本地图片';
      local.setAttribute('aria-label', pick.textContent);
      use.textContent = state.bg === 'photo' ? '正在使用' : '使用照片';
      use.setAttribute('aria-pressed', String(state.bg === 'photo'));
      mask.slider.value = state.mask;
      mask.slider.disabled = state.bg === 'original';
      mask.out.textContent = state.mask + '%';
      font.value = state.font;
      name.hidden = state.font !== 'custom';
      if (name.value !== state.name) name.value = state.name;
      size.slider.value = state.size || 14;
      size.out.textContent = state.size ? state.size + ' px' : '默认';
      preview.style.fontFamily = family;
      preview.style.fontSize = (state.size || 14) + 'px';
      const previewTint = state.bg === 'original' ? 'transparent' : 'var(--upt-veil)';
      preview.style.color = state.bg === 'original' ? '#f4f7ff' : 'var(--dsw-alias-label-primary,#10131a)';
      if (previewLayer !== layer) {
        previewLayer = layer;
        preview.style.backgroundImage = 'linear-gradient(' + previewTint + ',' + previewTint + '),' + layer;
      }
      preview.style.backgroundSize = '100% 100%,' + fitSize;
      preview.style.backgroundRepeat = 'no-repeat';
    }
    function update(patch, reset, remember) {
      if (reset || 'bg' in patch || 'image' in patch) cancel();
      const next = { ...state, ...patch };
      try {
        if (reset) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(next));
      } catch {
        render();
        status('本机存储不可用或空间不足，未保存更改。', true);
        return false;
      }
      if (remember) previous = { bg: state.bg, image: state.image, mask: state.mask, fit: state.fit };
      else if (reset || 'image' in patch) previous = null;
      state = next;
      render();
      if (!pending) status('外观已保存到本机。');
      return true;
    }
    function cancel() {
      pending?.abort();
      pending = null;
      download.textContent = '导入';
      upload.setAttribute('aria-busy', 'false');
    }
    async function importPhoto(source, online) {
      cancel();
      const task = pending = new AbortController();
      upload.setAttribute('aria-busy', 'true');
      download.textContent = '取消';
      status(online ? '正在下载图片…' : '正在处理图片…');
      const timeout = setTimeout(() => task.abort(), 20000);
      try {
        const chosen = await source(task.signal);
        if (task.signal.aborted || pending !== task) return;
        const image = await photo(chosen);
        if (task.signal.aborted || pending !== task || !root.isConnected) return;
        if (update({ bg: 'photo', image }, false, true)) {
          if (online) url.value = '';
          status(chosen.type === 'image/gif' ? '已将 GIF 首帧设为全局背景。' : '已设为全局背景，图片只保存在本机。');
        }
      } catch (e) {
        if (pending === task) status(task.signal.aborted ? '导入超时，请重试。' :
          e.name === 'Error' ? e.message : '导入失败，请检查图片或尝试本地导入。', true);
      } finally {
        clearTimeout(timeout);
        if (pending === task) cancel();
      }
    }
    function importURL() {
      if (pending) { cancel(); status('已取消导入。'); return; }
      let address;
      try {
        address = new URL(url.value.trim());
        if (address.protocol !== 'https:' || address.username || address.password || address.port) throw Error();
        address.hash = '';
      } catch { status('请填写公开可访问的 HTTPS 图片直链。', true); return; }
      return importPhoto(async signal => {
        const res = await fetch('/dsh-up-t/wallpaper', {
          method: 'POST', signal, cache: 'no-store', redirect: 'error',
          headers: { 'Content-Type': 'application/json', 'x-dsh-up-t': '1' },
          body: JSON.stringify({ url: address.href }),
        });
        if (!res.ok) {
          const failure = await res.json().catch(() => null);
          throw Error(failure?.error || '图片下载失败，请检查网址或使用本地图片。');
        }
        return res.blob();
      }, true);
    }
    url.onkeydown = e => {
      if (e.key === 'Escape' || (e.altKey && e.shiftKey && e.code === 'KeyB')) return;
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); if (!pending) importURL(); }
    };
    file.onchange = () => {
      const chosen = file.files?.[0];
      file.value = '';
      if (chosen) return importPhoto(() => chosen);
    };
    function consume(event) { event.preventDefault(); event.stopPropagation(); }
    upload.ondragover = event => {
      consume(event);
      upload.setAttribute('data-over', '');
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    };
    upload.ondragleave = () => upload.removeAttribute?.('data-over');
    upload.ondrop = event => {
      consume(event);
      upload.ondragleave();
      const transfer = event.dataTransfer;
      if (transfer?.files?.length) return importPhoto(() => transfer.files[0]);
      const link = transfer?.getData?.('text/uri-list')?.split(/\r?\n/).find(v => /^https:\/\//i.test(v));
      if (link) { url.value = link; status('点击导入，将图片保存到本机。'); }
      else status('请拖入图片文件或 HTTPS 图片直链。', true);
    };
    const pasteTarget = container.closest?.('.panel') ?? root;
    pasteTarget.onpaste = event => {
      if (container.closest?.('.theme')?.hidden || pasteTarget.hidden) return;
      const chosen = Array.from(event.clipboardData?.files ?? []).find(f => f.type.startsWith('image/'));
      if (chosen) { consume(event); return importPhoto(() => chosen); }
      // Keep normal text paste available in the URL and font controls.
      if (event.target === url || event.target === name) return;
      const link = event.clipboardData?.getData?.('text/plain')?.trim();
      if (link && /^https:\/\//i.test(link)) {
        consume(event); url.value = link; status('点击导入，将图片保存到本机。');
      }
    };
    font.onchange = () => {
      if (font.value === 'custom' && !state.name) {
        name.hidden = false;
        name.focus();
      } else update({ font: font.value });
    };
    name.oninput = () => {
      if (!fontOK(name.value)) return status('请输入字体名称，只可用中英文、数字、空格、下划线和短横线。', true);
      update({ font: 'custom', name: name.value });
    };
    render();
    status('图片保存到本机。网址仅在导入时访问。');
  }
  window.__DSHAppearance = { mount };
})();
