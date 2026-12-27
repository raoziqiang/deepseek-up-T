// The owner requests one explicit import. Never forward desktop cookies,
// authorization, arbitrary headers or a referrer to an image host.
import { lookup } from 'node:dns/promises';
import { get } from 'node:https';
import { BlockList, isIP } from 'node:net';
import { networkInterfaces } from 'node:os';

export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
export class WallpaperError extends Error {}
const invalidURL = '请使用公开可访问的 HTTPS 图片直链。';
const tooLarge = '图片超过 20 MB，请换一张较小的图片。';
const notImage = '该网址没有返回支持的图片。请使用图片直链或选择本地图片。';
const blocked = new BlockList();
for (const range of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24',
  '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24',
  '224.0.0.0/4', '240.0.0.0/4', '2001::/23', '2001:db8::/32', '2002::/16', '3fff::/20',
]) {
  const [address, bits] = range.split('/');
  blocked.addSubnet(address, Number(bits), isIP(address) === 4 ? 'ipv4' : 'ipv6');
}
const unicast = new BlockList();
unicast.addSubnet('2000::', 3, 'ipv6');

function publicAddress({ address }) {
  if (isIP(address) === 4) return !blocked.check(address, 'ipv4');
  return isIP(address) === 6 && unicast.check(address, 'ipv6') && !blocked.check(address, 'ipv6');
}

// A local Meta TUN interface hands out DNS tokens in the benchmarking range.
// Accept those only for names, never literal IPs or the adapter's /30.
function tunnelDNS(address, interfaces) {
  if (isIP(address) !== 4 || !address.startsWith('198.18.') || /^198\.18\.0\.[0-3]$/.test(address)) return false;
  return (interfaces().Meta ?? []).some(i => !i.internal && i.cidr === '198.18.0.1/30');
}

function destination(input, base) {
  if (typeof input !== 'string' || !input.trim() || input.length > 4096) throw new WallpaperError(invalidURL);
  let url;
  try { url = new URL(input, base); } catch { throw new WallpaperError(invalidURL); }
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      /(?:^|\.)(?:localhost|local|internal|home\.arpa)\.?$/i.test(url.hostname)) {
    throw new WallpaperError(invalidURL);
  }
  url.hash = '';
  return url;
}

// Use the approved address for this one TLS connection. The URL hostname
// stays intact for Host, SNI, and certificate verification.
function openImage(url, { address, family }, signal) {
  return new Promise((resolve, reject) => {
    const req = get(url, {
      agent: false, family, signal,
      lookup(_host, opts, callback) {
        if (opts.all) callback(null, [{ address, family }]);
        else callback(null, address, family);
      },
      headers: { Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,image/bmp' },
    }, resolve);
    req.once('error', reject);
  });
}

function imageType(b) {
  if (b.length < 12) return;
  const tag = (at, len) => b.toString('latin1', at, at + len);
  if (b.readUInt32BE(0) === 0x89504e47 && b.readUInt32BE(4) === 0x0d0a1a0a) return 'image/png';
  if (b[0] === 255 && b[1] === 216 && b[2] === 255) return 'image/jpeg';
  if (tag(0, 4) === 'RIFF' && tag(8, 4) === 'WEBP') return 'image/webp';
  if (['GIF87a', 'GIF89a'].includes(tag(0, 6))) return 'image/gif';
  if (tag(4, 4) === 'ftyp' && ['avif', 'avis'].includes(tag(8, 4))) return 'image/avif';
  if (tag(0, 2) === 'BM') return 'image/bmp';
}

async function readRemote(input, signal, resolve, open, interfaces) {
  let url = destination(input);
  for (let hop = 0; hop <= 3; hop++) {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const family = isIP(host);
    if (!family && !host.includes('.')) throw new WallpaperError(invalidURL);
    const addresses = family ? [{ address: host, family }] : await resolve(host, { all: true });
    signal.throwIfAborted();
    if (!addresses.length || !addresses.every(a => publicAddress(a) ||
        (!family && tunnelDNS(a.address, interfaces)))) throw new WallpaperError(invalidURL);
    const selected = addresses.find(a => a.family === 4) ?? addresses[0];
    const res = await open(url, selected, signal);
    try {
      if ([301, 302, 303, 307, 308].includes(res.statusCode)) {
        url = destination(res.headers.location, url);
        continue;
      }
      if (res.statusCode !== 200) throw new WallpaperError('图片网站拒绝访问或图片不存在，请尝试本地导入。');
      if (Number(res.headers['content-length']) > MAX_IMAGE_BYTES) throw new WallpaperError(tooLarge);
      const declared = (res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      if (declared && !/^image\/(?:png|jpeg|jpg|webp|gif|avif|bmp)$/i.test(declared) &&
          declared !== 'application/octet-stream') throw new WallpaperError(notImage);
      let size = 0;
      const chunks = [];
      for await (const part of res) {
        signal.throwIfAborted();
        size += part.length;
        if (size > MAX_IMAGE_BYTES) throw new WallpaperError(tooLarge);
        chunks.push(part);
      }
      const body = Buffer.concat(chunks, size);
      const type = imageType(body);
      if (!type) throw new WallpaperError(notImage);
      return { body, type };
    } finally {
      res.destroy();
    }
  }
  throw new WallpaperError('图片网址跳转次数过多，请使用最终图片直链。');
}

export async function downloadWallpaper(input, { resolve = lookup, open = openImage, interfaces = networkInterfaces,
  signal = AbortSignal.timeout(15_000) } = {}) {
  signal.throwIfAborted();
  // Bound DNS resolution as well as downloading. A late resolution cannot
  // open a connection because readRemote checks the same signal.
  let abort;
  try {
    const aborted = new Promise((_, reject) => {
      abort = () => reject(new WallpaperError('下载超时或已取消，请检查网络。'));
      signal.addEventListener('abort', abort, { once: true });
    });
    return await Promise.race([aborted, readRemote(input, signal, resolve, open, interfaces)]);
  } catch (error) {
    if (error instanceof WallpaperError) throw error;
    throw new WallpaperError('无法连接图片网站，请检查网络或选择本地图片。');
  } finally {
    signal.removeEventListener('abort', abort);
  }
}
