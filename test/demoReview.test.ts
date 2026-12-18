import assert from 'node:assert/strict';
import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'node:test';

it('requires a new review when the committed image or the captured scene changes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'traefik-demo-review-'));
  try {
    const images = path.join(dir, 'docs/images');
    const scenes = path.join(images, 'frames/scenes.json');
    const script = path.join(dir, 'scripts/check-demo-review.cjs');
    fs.mkdirSync(path.dirname(scenes), { recursive: true });
    fs.mkdirSync(path.dirname(script));
    fs.copyFileSync(path.resolve('scripts/check-demo-review.cjs'), script);
    fs.writeFileSync(scenes, JSON.stringify({ 'hover.png': 'original scene' }));
    fs.writeFileSync(path.join(images, 'hover.png'), 'original image');

    const run = (...args: string[]): SpawnSyncReturns<string> =>
      spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } });
    assert.equal(run('--record').status, 0);
    assert.equal(run().status, 0);

    fs.writeFileSync(path.join(images, 'hover.png'), 'other image');
    const swapped = run();
    assert.equal(swapped.status, 1);
    assert.match(swapped.stdout, /committed image changed/);

    fs.writeFileSync(scenes, JSON.stringify({ 'hover.png': 'changed scene' }));
    assert.match(run().stdout, /captured scene and committed image changed/);
    assert.equal(run('--record').status, 0);
    assert.equal(run().status, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
