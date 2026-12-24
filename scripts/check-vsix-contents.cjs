const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const vsix = fs.readdirSync(root).filter((name) => name.endsWith('.vsix')).sort().at(-1);
if (!vsix) throw new Error('No VSIX found. Run npm run package first.');
const listing = zipEntries(fs.readFileSync(path.join(root, vsix)));
const lowerListing = listing.map((file) => file.toLowerCase());
const required = ['extension/package.json', 'extension/readme.md', 'extension/client/out/extension.js', 'extension/server/out/server.js', 'extension/license.txt'];
for (const file of required) if (!lowerListing.includes(file)) throw new Error(`VSIX is missing ${file}`);
const forbidden = listing.filter((file) => /(?:node_modules|\/src\/|\/test\/|\/scripts\/|\/npm\/|catalog\.json$)/.test(file));
if (forbidden.length) throw new Error(`VSIX contains development files:\n${forbidden.join('\n')}`);
console.log(`Checked ${vsix}: ${listing.filter(Boolean).length} files.`);

// Reads names from the ZIP central directory so the check needs no unzip binary (absent on some Windows runners).
function zipEntries(buffer) {
  const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end < 0) throw new Error('VSIX is not a ZIP archive.');
  const count = buffer.readUInt16LE(end + 10);
  let offset = buffer.readUInt32LE(end + 16);
  const names = [];
  for (let index = 0; index < count; index += 1) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) throw new Error('Corrupt VSIX central directory.');
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    names.push(buffer.toString('utf8', offset + 46, offset + 46 + nameLength));
    offset += 46 + nameLength + extraLength + commentLength;
  }
  return names;
}
