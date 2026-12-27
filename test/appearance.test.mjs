import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../plugins/dsh-up-t/assets/appearance.js', import.meta.url), 'utf8');
class Element {
  constructor(tag) {
    Object.assign(this, { tag, style: {}, children: [], attrs: {}, isConnected: true });
  }
  appendChild(el) { this.children.push(el); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name, value) { this.attrs[name] = value; }
  focus() {}
  getContext() { return { drawImage() {} }; }
  toDataURL() { return 'data:image/webp;base64,YQ=='; }
  all() { return [this, ...this.children.flatMap(c => c.all())]; }
}
function start(stored) {
  const page = new Element('head');
  const mount = new Element('div');
  const db = {
    value: stored,
    setItem(key, value) { this.value = value; },
    getItem() { return this.value; },
    removeItem() { this.value = null; },
  };
  const sandbox = {
    document: { head: page, createElement: tag => new Element(tag) },
    window: {}, localStorage: db, URL, AbortController, setTimeout, clearTimeout,
    createImageBitmap: async () => ({ width: 2000, height: 1500, close() {} }),
  };
  vm.runInNewContext(source, sandbox);
  const css = () => page.children[0].textContent;
  const open = () => sandbox.window.__DSHAppearance.mount(mount);
  const find = key => mount.all().find(e => [e.attrs['aria-label'], e.type, e.attrs.role].includes(key));
  const change = (label, value) => {
    const el = find(label);
    el.value = value;
    (el.oninput || el.onchange)();
  };
  const choose = label => mount.all().find(e => e.tag === 'button' &&
    (e.textContent === label || e.children.some(c => c.textContent === label))).onclick();
  return { page, mount, db, css, open, find, change, choose, sandbox };
}

test('全局背景使用一个视口坐标系，覆盖导航、主面板、工具栏和设置，保留控件原样', () => {
  const view = start(JSON.stringify({ bg: 'lake', mask: 70 }));
  const css = view.css();
  for (const surface of ['#root', '_frame', '_sidebarCol', '_centerCol', 'data-rightbar-col',
    'data-global-panel', 'data-shell-bottom', 'data-phase', 'data-shortcut-modal', 'data-plugin-bar']) {
    assert.ok(css.includes(surface), surface);
  }
  assert.match(css, /background-attachment:\s*fixed/);
  assert.doesNotMatch(css, /#root\s+\*\s*\{|opacity:\s*0/);
  view.open();
  assert.ok(view.mount.all().some(e => e.textContent === '全局背景'));
  view.change('遮罩浓度', '35');
  assert.match(view.css(), /35%/);
  view.choose('恢复原版');
  assert.equal(view.css(), '');
});

test('导入图片直链只调用同源受保护接口，保存重新编码的图片，忽略迟到的请求', async () => {
  const a = start();
  a.open();
  const url = a.find('url');
  assert.ok(url, '外观面板缺少图片网址入口');
  let requests = 0;
  let finish;
  a.sandbox.fetch = async (path, opts) => {
    requests++;
    assert.equal(path, '/dsh-up-t/wallpaper');
    assert.equal(opts.method, 'POST');
    assert.equal(opts.headers['x-dsh-up-t'], '1');
    assert.equal(JSON.parse(opts.body).url, 'https://example.org/sky.jpg?opaque=123');
    return { ok: true, blob: async () => ({ type: 'image/jpeg', size: 450 }) };
  };
  url.value = 'file:///secret';
  await a.choose('导入');
  assert.equal(requests, 0);
  assert.match(a.find('status').textContent, /HTTPS/i);
  url.value = 'https://example.org/sky.jpg?opaque=123';
  await a.choose('导入');
  assert.equal(requests, 1);
  assert.equal(JSON.parse(a.db.value).bg, 'photo');
  assert.doesNotMatch(a.db.value + a.css(), /example\.org|opaque/);
  assert.equal(url.value, '');
  assert.match(start(a.db.value).css(), /data:image\/webp/);
  a.sandbox.fetch = () => new Promise(resolve => { finish = resolve; });
  url.value = 'https://example.org/next.jpg';
  const pending = a.choose('导入');
  a.choose('晨光');
  finish({ ok: true, blob: async () => ({ type: 'image/png', size: 400 }) });
  await pending;
  assert.equal(JSON.parse(a.db.value).bg, 'dawn');
});

test('拖放或粘贴的图片走本地处理，导入失败保留上一张', async () => {
  const a = start();
  a.open();
  const drop = a.mount.all().find(e => typeof e.ondrop === 'function');
  assert.ok(drop);
  const event = { preventDefault() {}, stopPropagation() {},
    dataTransfer: { files: [{ type: 'image/png', size: 25 }] } };
  await drop.ondrop(event);
  assert.equal(JSON.parse(a.db.value).bg, 'photo');
  const old = a.db.value;
  const paste = a.mount.all().find(e => typeof e.onpaste === 'function');
  assert.ok(paste);
  await paste.onpaste({ ...event, clipboardData: { files: [{ type: 'image/jpeg', size: 32 * 1024 * 1024 }] } });
  assert.equal(a.db.value, old);
  assert.match(a.find('status').textContent, /MB/);
  a.choose('清除图片');
  await paste.onpaste({ ...event, clipboardData: event.dataTransfer });
  assert.equal(JSON.parse(a.db.value).bg, 'photo');
});

test('撤销导入恢复旧背景和遮罩，保留导入后调整的字体', async () => {
  const a = start();
  a.open();
  a.choose('晨光');
  a.change('遮罩浓度', '70');
  const upload = a.find('file');
  upload.files = [{ type: 'image/png', size: 32 }];
  await upload.onchange();
  a.change('图片适配', 'contain');
  a.change('遮罩浓度', '25');
  a.change('正文字体', 'mono');
  assert.match(a.css(), /--upt-fit:contain/);
  a.choose('撤销导入');
  const stored = JSON.parse(a.db.value);
  assert.deepEqual([stored.bg, stored.image, stored.mask, stored.fit, stored.font],
    ['dawn', '', 70, 'cover', 'mono']);
});

test('预设、字体与字号立即生效，重开与重载不重复注入，支持完整还原', () => {
  const a = start();
  assert.equal(a.css(), '');
  a.open();
  a.choose('极光');
  a.change('遮罩浓度', '78');
  a.change('正文字体', 'song');
  a.change('正文字号', '18');
  assert.match(a.css(), /78%/);
  assert.match(a.css(), /SimSun/);
  assert.match(a.css(), /--dsh-content-font-size:18px/);
  assert.doesNotMatch(a.css(), /font-family-code|font-family-terminal/);
  assert.equal(start(a.db.value).css(), a.css());
  a.open();
  assert.equal(a.mount.children.length, 1);
  assert.equal(a.page.children.length, 1);
  a.choose('还原全部外观');
  assert.equal(a.css(), '');
  assert.equal(a.db.value, null);
});

test('拒绝恶意字体、URL 和异常存储，配额不足时保留旧状态', () => {
  const a = start(JSON.stringify({ bg: 'photo', image: 'url(https://evil)', name: '";}body{', font: 'custom', size: 99 }));
  assert.equal(a.css(), '');
  assert.equal(start('{').css(), '');
  a.open();
  a.change('正文字体', 'custom');
  a.change('本机字体名', '思源黑体');
  assert.match(a.css(), /思源黑体/);
  const previous = a.css();
  a.change('本机字体名', 'x";}@import url(https://evil);');
  assert.equal(a.css(), previous);
  a.db.setItem = () => { throw Error('QuotaExceeded'); };
  a.choose('晨光');
  assert.equal(a.css(), previous);
  assert.match(a.find('status').textContent, /未保存/);
});

test('本地上传只保存处理后的栅格，清除时保留字体', async () => {
  const a = start();
  a.open();
  a.change('正文字体', 'mono');
  const upload = a.find('file');
  upload.files = [{ type: 'image/svg+xml', size: 100 }];
  await upload.onchange();
  assert.match(a.find('status').textContent, /WebP/);
  upload.files = [{ type: 'image/jpeg', size: 100 }];
  await upload.onchange();
  assert.match(a.css(), /data:image\/webp/);
  assert.equal(start(a.db.value).css(), a.css());
  a.choose('清除图片');
  assert.doesNotMatch(a.css(), /data:image/);
  assert.match(a.css(), /Consolas/);
  assert.equal(JSON.parse(a.db.value).image, '');
});
