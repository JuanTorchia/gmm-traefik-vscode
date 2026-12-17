// Compare the reviewed documentation assets and the real editor content captured for each one.
// Only an explicit --record after visual review updates the committed baseline.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const images = path.resolve(__dirname, '../docs/images');
const baseline = path.resolve(__dirname, '../docs/demo-review.json');
const scenes = JSON.parse(fs.readFileSync(path.join(images, 'frames/scenes.json'), 'utf8'));
const current = {};
for (const name of Object.keys(scenes).sort()) {
  const file = fs.readFileSync(path.join(images, name));
  current[name] = { scene: scenes[name], image: createHash('sha256').update(file).digest('hex') };
}

if (process.argv.includes('--record')) {
  fs.writeFileSync(baseline, JSON.stringify(current, null, 2) + '\n');
} else {
  const reviewed = JSON.parse(fs.readFileSync(baseline, 'utf8'));
  const rows = ['| Image | Reviewed content |', '| --- | --- |'];
  for (const name of new Set([...Object.keys(current), ...Object.keys(reviewed)])) {
    const changed = [];
    if (current[name]?.scene !== reviewed[name]?.scene) changed.push('captured scene');
    if (current[name]?.image !== reviewed[name]?.image) changed.push('committed image');
    if (changed.length) process.exitCode = 1;
    rows.push(`| ${name} | ${changed.length ? 'Review required: ' + changed.join(' and ') + ' changed' : 'Matches reviewed baseline'} |`);
  }
  const report = rows.join('\n') + '\n';
  process.stdout.write(report);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, report);
}
