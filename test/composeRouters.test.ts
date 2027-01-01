import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { analyzeDocument } from '../server/src/analyzer';
import { DEFAULT_SETTINGS } from '../server/src/model';
import { collectWorkspaceDefinitions } from '../server/src/providers';
import { validateDocument } from '../server/src/validator';

function messages(text: string, version = DEFAULT_SETTINGS.version): string[] {
  const state = analyzeDocument(TextDocument.create('file:///workspace/docker-compose.yml', 'yaml', 1, text));
  return validateDocument(state, { ...DEFAULT_SETTINGS, version }, collectWorkspaceDefinitions([state]), ['/workspace']).map(({ message }) => String(message));
}

const RULE = 'traefik.http.routers.app.rule=PathPrefix(`/app`)';
const SERVICE = 'traefik.http.routers.app.service=app';
const PORT = 'traefik.http.services.app.loadbalancer.server.port=80';
const DUPLICATE = ['Router “app” is defined more than once.'];

const list = (name: string, labels: string[]): string => `  ${name}:\n    image: app\n    labels:\n${labels.map((label) => `      - ${label}\n`).join('')}`;
const blueGreen = (blue: string[], green = blue): string[] => messages(`services:\n${list('blue', blue)}${list('green', green)}`);

// Expected results observed with traefik:v3.8.3 and traefik:v2.11.
describe('router defined by several Compose services', () => {
  it('accepts the same router in each service', () => {
    assert.deepEqual(blueGreen([RULE, SERVICE, PORT]), []);
    assert.deepEqual(blueGreen([RULE, PORT]), []);
    assert.deepEqual(blueGreen([RULE, PORT], [PORT, RULE]), []);
    assert.deepEqual(blueGreen([RULE, 'traefik.http.routers.app.service=app@file']), []);
    assert.deepEqual(blueGreen(['traefik.tcp.routers.app.rule=HostSNI(`*`)', 'traefik.tcp.services.app.loadbalancer.server.port=80']), []);
  });

  it('accepts servers on different ports', () => {
    assert.deepEqual(blueGreen([RULE, PORT], [RULE, PORT.replace('80', '81')]), []);
  });

  it('reads map labels, anchors, merge keys and Swarm labels', () => {
    const map = '      traefik.http.routers.app.rule: PathPrefix(`/app`)\n      traefik.http.routers.app.service: app\n';
    assert.deepEqual(messages(`services:\n${list('blue', [RULE, SERVICE])}  green:\n    image: app\n    labels:\n${map}      ${PORT.replace('=', ': ')}\n`), []);
    const shared = 'x-labels: &labels\n  traefik.http.services.app.loadbalancer.server.port: 80\n';
    const merged = (name: string): string => `  ${name}:\n    image: app\n    deploy:\n      labels:\n        <<: *labels\n        traefik.http.routers.app.rule: PathPrefix(\`/app\`)\n`;
    assert.deepEqual(messages(`${shared}services:\n${merged('blue')}${merged('green')}`), []);
  });

  it('reports routers with different options', () => {
    assert.deepEqual(blueGreen([RULE, PORT], [RULE.replace('/app', '/other'), PORT]), DUPLICATE);
    assert.deepEqual(blueGreen([RULE, PORT, 'traefik.http.routers.app.priority=1'], [RULE, PORT, 'traefik.http.routers.app.priority=2']), DUPLICATE);
    assert.deepEqual(blueGreen([RULE, PORT, 'traefik.http.routers.app.priority=1'], [RULE, PORT]), DUPLICATE);
    assert.deepEqual(blueGreen([RULE.replace('/app', '/{{ .Blue }}'), PORT], [RULE.replace('/app', '/{{ .Gren }}'), PORT]), DUPLICATE);
  });

  it('reports identical routers that Traefik links to a different service in each container', () => {
    assert.deepEqual(blueGreen([RULE]), DUPLICATE);
    assert.deepEqual(blueGreen([RULE, PORT], [RULE, PORT.replace('services.app', 'services.green')]), DUPLICATE);
    assert.deepEqual(blueGreen([RULE, PORT, PORT.replace('services.app', 'services.other')]), DUPLICATE);
  });

  it('reports identical routers whose service or middleware differs', () => {
    const passHost = 'traefik.http.services.app.loadbalancer.passhostheader=';
    assert.deepEqual(blueGreen([RULE, PORT, `${passHost}true`], [RULE, PORT, `${passHost}false`]), DUPLICATE);
    const middleware = ['traefik.http.routers.app.middlewares=strip', 'traefik.http.middlewares.strip.stripprefix.prefixes=/a'];
    assert.deepEqual(blueGreen([RULE, PORT, ...middleware]), []);
    assert.deepEqual(blueGreen([RULE, PORT, ...middleware], [RULE, PORT, middleware[0], middleware[1].replace('/a', '/b')]), DUPLICATE);
  });

  it('reports a router defined twice in the same service', () => {
    assert.deepEqual(messages(`services:\n${list('blue', [RULE, PORT, RULE.replace('/app', '/other')])}`), DUPLICATE);
    assert.deepEqual(blueGreen([RULE, PORT, RULE]), DUPLICATE);
  });
});

describe('labels that are not Traefik options', () => {
  const unknown = (label: string, version = DEFAULT_SETTINGS.version): boolean => {
    const found = messages(`services:\n${list('app', [`${label}=x`])}`, version);
    assert.ok(found.every((message) => message === `Unknown Traefik label “${label}”.`), found.join());
    return found.length > 0;
  };

  it('accepts custom labels, which Traefik ignores', () => {
    for (const label of ['traefik.constraint-label', 'traefik.constraint-label-stack', 'traefik.random.value', 'traefik.environment', 'traefik.docker.lbswarm']) {
      assert.equal(unknown(label), false, label);
      assert.equal(unknown(label, '2.11'), false, label);
    }
  });

  it('reports typos and options in the wrong place', () => {
    for (const label of [
      'traefik.htpp.routers.app.rule', 'traefik.htttpp.routers.app.rule', 'traefik.https.routers.app.rule', 'traefik.tpc.routers.app.rule',
      'traefik.enabled', 'traefik.enbale', 'traefik.enable-app', 'traefik.dokcer.network', 'traefik.docker.netwrok', 'traefik.swam.network',
      'traefik.http.router.app.rule', 'traefik.http.routers.app.rules', 'traefik.http-app.rule',
      'traefik.routers.app.rule', 'traefik.router.app.rule', 'traefik.middlewares.app.compress', 'traefik.rule', 'traefik.network',
      'traefik.certificatesresolvers.le.acme.email', 'traefik.frontend.rule', 'traefik.web.frontend.rule', 'traefik.port', 'traefik.backend',
    ]) {
      assert.equal(unknown(label), true, label);
      assert.equal(unknown(label, '2.11'), true, label);
    }
  });
});
