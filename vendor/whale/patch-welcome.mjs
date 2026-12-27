// 保留当前版本完整的欢迎页，只插入本项目的样式、动画脚本和画布。
import { readFile, writeFile } from 'node:fs/promises';

const [src, out] = process.argv.slice(2);
if (!src || !out) throw new Error('usage: node patch-welcome.mjs <inHtml> <outHtml>');
let html = await readFile(src, 'utf8');
if (html.includes('whale-stage') || html.includes('cyber-splash.js')) {
  throw new Error('patch-welcome: source already patched');
}

function insertBefore(anchor, content) {
  const pos = html.indexOf(anchor);
  if (pos < 0 || pos !== html.lastIndexOf(anchor)) {
    throw new Error(`patch-welcome: expected one ${anchor}`);
  }
  html = html.slice(0, pos) + content + '\n    ' + html.slice(pos);
}

insertBefore('<script src="../lib/welcome/welcome.js" defer></script>',
  `<link rel="stylesheet" href="whale.css">
    <script src="../lib/welcome/cyber-splash.js" defer></script>
    <script src="whale-splash.js" defer></script>`);
insertBefore('<div id="root"></div>', '<canvas id="whale-stage" aria-hidden="true"></canvas>');
await writeFile(out, html, 'utf8');
