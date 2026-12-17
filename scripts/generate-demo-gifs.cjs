#!/usr/bin/env node
// Turns the frames captured by `npm run demo:capture` (docs/images/frames) into
// the README screenshots and the animated tour. Uses ImageMagick's magick or convert.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const path = require('node:path');

const frames = path.resolve(__dirname, '..', 'docs', 'images', 'frames');
const images = process.argv[2] ? path.resolve(process.argv[2]) : path.dirname(frames);
fs.mkdirSync(images, { recursive: true });
const convert = process.env.IMAGEMAGICK_CONVERT || 'magick';
// The capture runs a 1600x1000 Xvfb screen; the VS Code window sits at this rectangle.
const WINDOW = '1440x900+80+50';

const stills = {
  '01-outline': 'outline.png',
  '02-diagnostics': 'diagnostics.png',
  '03-hover': 'hover.png',
  '04-completion-2': 'completion.png',
  '05-labels-1': 'labels.png',
  '06-certificate-hover': 'certificate-hover.png',
  '07-certview-lens': 'certview-lens.png',
  '08-certview-open': 'certview.png',
};

const tour = [
  ['02-diagnostics', 250],
  ['03-hover', 220],
  ['04-completion-0', 60],
  ['04-completion-1', 90],
  ['04-completion-2', 110],
  ['04-completion-3', 160],
  ['05-labels-1', 160],
  ['05-labels-2', 160],
  ['06-certificate-hover', 220],
  ['08-certview-open', 250],
];

// A fresh capture lists exactly the frames it produced; older PNG-only archives can still render.
const captureFile = path.join(frames, 'capture.json');
const captured = fs.existsSync(captureFile) ? JSON.parse(fs.readFileSync(captureFile, 'utf8')) : null;
const frame = (name) => {
  const file = path.join(frames, `${name}.png`);
  if ((captured && !Object.hasOwn(captured, name)) || !fs.existsSync(file)) throw new Error(`Missing frame ${file}. Run npm run demo:capture first.`);
  return file;
};

for (const [name, output] of Object.entries(stills)) {
  execFileSync(convert, [frame(name), '-crop', WINDOW, '+repage', '-resize', '1200x', '-strip', path.join(images, output)]);
}

execFileSync(convert, buildGifArgs());

function buildGifArgs() {
  const out = [];
  for (const [name, delay] of tour) {
    out.push('-delay', String(delay), '(', frame(name), '-crop', WINDOW, '+repage', '-resize', '960x', ')');
  }
  return [...out, '-loop', '0', '-colors', '128', '-layers', 'Optimize', path.join(images, 'demo.gif')];
}

// Keep editor content separate from pixels, which vary with fonts and Electron rendering.
if (captured) {
  const signatures = Object.fromEntries(Object.entries(stills).map(([name, file]) => [file, captured[name]]));
  signatures['demo.gif'] = createHash('sha256').update(JSON.stringify(tour.map(([name, delay]) => [captured[name], delay]))).digest('hex');
  fs.writeFileSync(path.join(frames, 'scenes.json'), JSON.stringify(signatures));
} else {
  fs.rmSync(path.join(frames, 'scenes.json'), { force: true });
}

console.log(`Wrote ${Object.keys(stills).length} screenshots and demo.gif to ${path.relative(process.cwd(), images)}.`);
