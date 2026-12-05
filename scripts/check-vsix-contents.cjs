const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const vsix = fs.readdirSync(root).filter((name) => name.endsWith('.vsix')).sort().at(-1);
if (!vsix) throw new Error('No VSIX found. Run npm run package first.');
const listing = execFileSync('unzip', ['-Z1', path.join(root, vsix)], { encoding: 'utf8' }).split(/\r?\n/);
const lowerListing = listing.map((file) => file.toLowerCase());
const required = ['extension/package.json', 'extension/readme.md', 'extension/client/out/extension.js', 'extension/server/out/server.js', 'extension/license.txt'];
for (const file of required) if (!lowerListing.includes(file)) throw new Error(`VSIX is missing ${file}`);
const forbidden = listing.filter((file) => /(?:node_modules|\/src\/|\/test\/|\/scripts\/|catalog\.json$)/.test(file));
if (forbidden.length) throw new Error(`VSIX contains development files:\n${forbidden.join('\n')}`);
console.log(`Checked ${vsix}: ${listing.filter(Boolean).length} files.`);
