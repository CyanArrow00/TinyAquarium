import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';

const files = ['index.html', 'menu.css', 'menu.js', 'market.js', 'browser-game.js', 'fish-design.mjs'];
const assets = new URL('../.worker-assets/', import.meta.url);
await mkdir(assets, { recursive: true });
await writeFile(new URL('.assetsignore', assets), ['*', ...files.map(file => '!' + file)].join('\n') + '\n');

const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
const marker = '<html lang="zh-CN">';
if (!html.includes(marker)) throw new Error('Cannot find the HTML marker for browser-local saves.');
await writeFile(new URL('index.html', assets), html.replace(marker, '<html lang="zh-CN" data-market="online">'));

await Promise.all(files.slice(1).map(file => copyFile(new URL('../' + file, import.meta.url), new URL(file, assets))));
