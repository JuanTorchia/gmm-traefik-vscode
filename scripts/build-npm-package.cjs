// Stages the standalone language server package in npm/out, with the version of the extension.
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
const out = path.join(root, 'npm/out');
fs.rmSync(out, { recursive: true, force: true });

const { metafile } = esbuild.buildSync({
  absWorkingDir: root,
  entryPoints: ['server/src/cli.ts'],
  outfile: 'npm/out/bin/traefik-language-server.js',
  bundle: true,
  format: 'cjs',
  platform: 'node',
  target: 'node22',
  minify: true,
  metafile: true,
});

const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const { name, ...manifest } = JSON.parse(fs.readFileSync(path.join(root, 'npm/package.json'), 'utf8'));
fs.writeFileSync(path.join(out, 'package.json'), JSON.stringify({ name, version, ...manifest }, null, 2) + '\n');
fs.copyFileSync(path.join(root, 'npm/README.md'), path.join(out, 'README.md'));
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(out, 'LICENSE'));

const bundled = new Set(Object.keys(metafile.inputs).map((file) => /^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+/.exec(file)?.[0]).filter(Boolean));
const notices = [...bundled].sort().map((directory) => {
  const dependency = JSON.parse(fs.readFileSync(path.join(root, directory, 'package.json'), 'utf8'));
  const license = fs.readdirSync(path.join(root, directory)).find((file) => /^licen[cs]e/i.test(file));
  if (!license) throw new Error(`${directory} has no license file`);
  return `${dependency.name} ${dependency.version}\n\n${fs.readFileSync(path.join(root, directory, license), 'utf8').trim()}\n`;
});
fs.writeFileSync(path.join(out, 'THIRD_PARTY_NOTICES'), notices.join(`\n${'-'.repeat(72)}\n\n`));
console.log(`Staged ${name} ${version} in npm/out.`);
