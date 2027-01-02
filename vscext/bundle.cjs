const esbuild = require('esbuild'),
  fs = require('fs');
// Not copyFileSync: it fails from the separate node_modules volume of the sandbox to the Windows folder.
const copy = (from, to) => fs.writeFileSync(to, fs.readFileSync(from));
esbuild.buildSync({
  entryPoints: ['src/extension.ts'],
  bundle: true,
  platform: 'node',
  external: ['vscode'],
  outfile: 'out/extension.js',
});
esbuild.buildSync({
  entryPoints: ['src/live.js'],
  bundle: true,
  platform: 'browser',
  format: 'esm',
  minify: true,
  outfile: 'media/live.js',
});
copy('node_modules/@novnc/novnc/LICENSE.txt', 'media/noVNC-LICENSE.txt');
for (const dep of ['yauzl', 'pend']) {
  const file = fs.readdirSync('node_modules/' + dep).find((n) => /^licen[cs]e/i.test(n));
  if (file) copy('node_modules/' + dep + '/' + file, 'media/' + dep + '-LICENSE.txt');
}

const root = 'node_modules/@novnc/novnc/';
for (const item of [
  'AUTHORS',
  'docs/LICENSE.MPL-2.0',
  'docs/LICENSE.BSD-2-Clause',
  'docs/LICENSE.BSD-3-Clause',
  'vendor/pako/LICENSE',
]) {
  copy(root + item, 'media/noVNC-' + item.replaceAll('/', '-') + '.txt');
}
