import { copyFile, mkdir, writeFile } from 'node:fs/promises';

const files = ['index.html', 'menu.css', 'menu.js', 'i18n.js', 'market.js', 'browser-game.js', 'fish-design.mjs'];
const assets = new URL('../.worker-assets/', import.meta.url);
await mkdir(assets, { recursive: true });
await writeFile(new URL('.assetsignore', assets), ['*', ...files.map(file => '!' + file)].join('\n') + '\n');

await Promise.all([
  copyFile(new URL('./_aquarium.html', import.meta.url), new URL('index.html', assets)),
  ...files.slice(1).map(file => copyFile(new URL('../' + file, import.meta.url), new URL(file, assets))),
]);
