import * as esbuild from 'esbuild';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const watch = process.argv.includes('--watch');
const outDir = path.join(__dirname, 'dist');

if (existsSync(outDir)) rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

cpSync(path.join(__dirname, 'public'), outDir, { recursive: true });
// 占位图标：实际生产前请替换为真实 PNG
const iconsDir = path.join(outDir, 'icons');
if (!existsSync(iconsDir)) mkdirSync(iconsDir, { recursive: true });

const entries = {
  background: { in: 'src/background/background.ts', out: 'background' },
  content: { in: 'src/content/content.ts', out: 'content' },
  popup: { in: 'src/popup/popup.ts', out: 'popup' },
};

const opts = {
  bundle: true,
  format: 'iife',
  target: 'chrome120',
  platform: 'browser',
  minify: !watch,
  sourcemap: watch ? 'inline' : false,
  logLevel: 'info',
};

const promises = Object.values(entries).map((e) =>
  watch
    ? esbuild.context({ ...opts, entryPoints: [e.in], outfile: path.join(outDir, `${e.out}.js`) }).then((ctx) => ctx.watch())
    : esbuild.build({ ...opts, entryPoints: [e.in], outfile: path.join(outDir, `${e.out}.js`) }),
);

await Promise.all(promises);

if (!watch) {
  console.log('Built to', outDir);
  console.log('Load extension: chrome://extensions → 加载已解压的扩展程序 → 选 dist/');
}
