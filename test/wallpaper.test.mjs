import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Readable } from 'node:stream';
import { downloadWallpaper, MAX_IMAGE_BYTES, WallpaperError } from '../plugins/dsh-up-t/lib/wallpaper.js';

const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const resolve = async () => [{ address: '93.184.216.34', family: 4 }];
function response(data = [png], headers = {}, statusCode = 200) {
  return Object.assign(Readable.from(data), { headers, statusCode });
}
const opts = { resolve, open: async () => response(), interfaces: () => ({}) };
const start = 'https://images.example.org/scene';

test('仅接受公开 HTTPS 图片，拒绝本机、带凭据地址、私有路由和非标准端口', async () => {
  let hits = 0;
  const denied = { ...opts, open: async () => { hits++; return response(); } };
  for (const url of ['http://example.com/file', 'javascript:1', 'data:image/png;base64,QQ==',
    'file:///local', 'https://me:secret@example.com/file', 'https://example.com:9000/a',
    'https://127.1', 'https://localhost.', 'https://10.0.1.2', 'https://169.254.169.254',
    'https://[::1]', 'https://[::ffff:192.168.1.2]', 'https://[fd00::12]', 'https://[fe80::4]',
    'https://198.18.2.1', 'https://name.local', 'https://printer', '', undefined]) {
    await assert.rejects(downloadWallpaper(url, denied), WallpaperError);
  }
  await assert.rejects(downloadWallpaper(start, {
    ...denied, resolve: async () => [...await resolve(), { address: '192.168.0.22', family: 4 }],
  }), WallpaperError);
  assert.equal(hits, 0);
});

test('TUN 的虚拟 DNS 地址仅在对应网卡启用时允许，禁止直接使用 IP 或网关', async () => {
  const fake = { ...opts, resolve: async () => [{ address: '198.18.2.14', family: 4 }] };
  await assert.rejects(downloadWallpaper(start, fake), WallpaperError);
  const tun = { ...fake, interfaces: () => ({ Meta: [{ cidr: '198.18.0.1/30', internal: false }] }) };
  assert.equal((await downloadWallpaper(start, tun)).type, 'image/png');
  await assert.rejects(downloadWallpaper('https://198.18.2.14/test', tun), WallpaperError);
  await assert.rejects(downloadWallpaper(start, { ...tun,
    resolve: async () => [{ address: '198.18.0.1', family: 4 }],
  }), WallpaperError);
});

test('图片跳转逐次验证域名和地址，并按内容识别图片', async () => {
  const requests = [];
  const result = await downloadWallpaper(start + '#fragment', {
    ...opts, open: async (url, bound) => {
      requests.push([url.href, bound.address]);
      return requests.length === 1 ? response([], { location: '/next' }, 302) :
        response([png.subarray(0, 5), png.subarray(5)], { 'content-type': 'application/octet-stream' });
    },
  });
  assert.deepEqual(requests, [[start, '93.184.216.34'], ['https://images.example.org/next', '93.184.216.34']]);
  assert.equal(result.type, 'image/png');
  assert.deepEqual(result.body, png);
  for (const location of ['https://127.0.0.1', 'http://example.org/next', start]) {
    let count = 0;
    await assert.rejects(downloadWallpaper(start, { ...opts,
      open: async () => { count++; return response([], { location }, 301); },
    }), WallpaperError);
    assert.equal(count, location === start ? 4 : 1);
  }
});

test('拒绝 HTML、SVG、伪图片和超限数据，错误信息不泄露地址', async () => {
  for (const open of [
    async () => response([png], { 'content-type': 'text/html' }),
    async () => response([Buffer.from('<svg><title>bad</title></svg>')], { 'content-type': 'image/png' }),
    async () => response([png], { 'content-length': String(MAX_IMAGE_BYTES + 1) }),
    async () => response([png, Buffer.alloc(MAX_IMAGE_BYTES)]),
    async () => response([png], {}, 404),
    async () => { throw Error('private URL ?id=123'); },
  ]) {
    await assert.rejects(downloadWallpaper(start, { ...opts, open }), err =>
      err instanceof WallpaperError && !/private|123|https:\/\//i.test(err.message));
  }
});

test('取消后即便 DNS 晚到也不建立连接', async () => {
  const controller = new AbortController();
  let done, opened = false;
  const pending = downloadWallpaper(start, {
    ...opts, signal: controller.signal, resolve: () => new Promise(fn => { done = fn; }),
    open: async () => { opened = true; return response(); },
  });
  controller.abort();
  await assert.rejects(pending, WallpaperError);
  done(await resolve());
  await new Promise(fn => setImmediate(fn));
  assert.equal(opened, false);
});
