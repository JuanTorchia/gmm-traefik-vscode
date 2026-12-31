import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { after, describe, it } from 'node:test';
import { checkPaths } from '../server/src/check';
import { DEFAULT_SETTINGS } from '../server/src/model';

const { problemMatcher: [{ pattern: [{ regexp }] }] } = JSON.parse(fs.readFileSync('.github/problem-matcher.json', 'utf8')) as { problemMatcher: { pattern: { regexp: string }[] }[] };
const MATCHER = new RegExp(regexp);
const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'traefik-check-'));

function write(file: string, ...lines: string[]): void {
  fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  fs.writeFileSync(path.join(root, file), `${lines.join('\n')}\n`);
}

const check = (...paths: string[]): ReturnType<typeof checkPaths> => checkPaths(paths, root, DEFAULT_SETTINGS);
const router = (service: string): string[] => ['http:', '  routers:', '    app:', '      rule: Host(`example.com`)', `      service: ${service}`];

describe('check command', () => {
  after(() => fs.rmSync(root, { recursive: true, force: true }));

  it('reports the declared diagnostics of the documented examples, in the format of the problem matcher', () => {
    const { lines, hasErrors } = checkPaths(['.'], path.resolve('examples'), DEFAULT_SETTINGS);
    const found = lines.slice(0, -1).map((line) => {
      const [, file, , , , , code] = MATCHER.exec(line) ?? assert.fail(line);
      return `${file} ${code}`;
    });
    const expected = fs.globSync('**/*.{yml,toml}', { cwd: 'examples' }).flatMap((file) => [...fs.readFileSync(path.join('examples', file), 'utf8').matchAll(/# EXPECT:\s*([^\r\n]+)/g)]
      .flatMap((match) => match[1].trim().split(/\s+/)).map((code) => `${file.split(path.sep).join('/')} ${code}`));
    assert.deepEqual(found.sort(), expected.sort());
    assert.equal(hasErrors, true);
  });

  it('fails only when there are errors', () => {
    write('warning/routes.yml', ...router('app'), '  services:', '    app:', '      loadBalancr: {}');
    const { lines, hasErrors } = check('warning');
    assert.deepEqual(lines, [
      'warning/routes.yml:8:7: warning: Unknown Traefik key “http.services.app.loadBalancr”. [traefik-unknown-key]',
      '0 errors, 1 warning, 0 notices in 1 Traefik file.',
    ]);
    assert.equal(hasErrors, false);
  });

  it('resolves references in files that are not checked', () => {
    write('split/routers.yml', ...router('shared'));
    assert.match(check('split/routers.yml').lines[0], /traefik-undefined-service/);
    write('split/services.yml', 'http:', '  services:', '    shared:', '      loadBalancer:', '        servers:', '          - url: http://app');
    assert.deepEqual(check('split/routers.yml').lines, ['0 errors, 0 warnings, 0 notices in 1 Traefik file.']);
  });

  it('counts a file once when several paths lead to it', () => {
    write('gateway/route.yml', 'apiVersion: gateway.networking.k8s.io/v1', 'kind: HTTPRoute', 'metadata:', '  name: app', 'spec:', '  rules:', '    - matches:', '        - path: { type: PathPrefix, value: / }');
    assert.deepEqual(check('gateway', './gateway/route.yml', path.join(root, 'gateway')).lines, ['0 errors, 0 warnings, 0 notices in 1 Traefik file.']);
  });

  it('uses the selected Traefik version', () => {
    write('version/traefik.yml', 'providers:', '  docker:', '    swarmMode: true');
    assert.match(checkPaths(['version'], root, DEFAULT_SETTINGS).lines[0], /traefik-wrong-version/);
    assert.equal(checkPaths(['version'], root, { ...DEFAULT_SETTINGS, version: '2.11' }).lines.length, 1);
  });

  it('keeps each problem on one line', () => {
    write('syntax/traefik.yml', 'api: {', 'log: [', '');
    write('syntax/routes.yml', ...router('"a\\e[31m\\n::error::b"'));
    const { lines, hasErrors } = check('syntax');
    for (const line of lines.slice(0, -1)) assert.match(line, MATCHER);
    assert.doesNotMatch(lines.join(''), /\p{Cc}/u);
    assert.equal(hasErrors, true);
  });

  it('ignores files that are not Traefik configuration', () => {
    write('other/config.yml', 'http: enabled');
    assert.deepEqual(check('other'), { lines: ['No Traefik configuration in 1 file.'], hasErrors: false });
  });

  it('rejects a path that does not exist', () => {
    assert.throws(() => check('missing'), /ENOENT/);
  });
});
