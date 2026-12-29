import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { analyzeDocument } from '../server/src/analyzer';
import { DEFAULT_SETTINGS } from '../server/src/model';
import { collectWorkspaceDefinitions, provideCodeActions } from '../server/src/providers';
import { validateDocument } from '../server/src/validator';

const URI = 'file:///workspace/docker-compose.yml';

function diagnose(text: string): string[] {
  const state = analyzeDocument(TextDocument.create(URI, 'yaml', 1, text));
  const lines = text.split('\n');
  return validateDocument(state, DEFAULT_SETTINGS, collectWorkspaceDefinitions([state]), ['/workspace'])
    .map(({ code, range }) => `${code} ${lines[range.start.line].slice(range.start.character, range.end.character)}`)
    .sort();
}

function proxy(flags: string[], ...extra: string[]): string {
  return ['  proxy:', '    image: traefik:v3.8.3', '    command:', ...flags.map((flag) => `      - ${flag}`), ...extra.map((line) => `    ${line}`), ''].join('\n');
}

function app(...labels: string[]): string {
  return ['  app:', '    image: nginx', '    labels:', ...labels.map((label) => `      - traefik.http.routers.app.${label}`), ''].join('\n');
}

const compose = (...services: string[]): string => `services:\n${services.join('')}`;

const RESOLVER = '--certificatesresolvers.le.acme.tlschallenge=true';
const UNDEFINED = ['traefik-undefined-certresolver lets', 'traefik-undefined-entrypoint websecur'];
const TYPOS = app('entrypoints=websecur', 'tls.certresolver=lets');

describe('static options in the flags of a Compose service', () => {
  it('reports insecure options', () => {
    for (const flag of ['--api.insecure=true', '--API.Insecure', '--api.insecure=1']) {
      assert.deepEqual(diagnose(compose(proxy([flag]))), [`sec-dashboard-insecure ${flag.split('=')[0]}`], flag);
    }
    assert.deepEqual(diagnose(compose(proxy(['--serversTransport.insecureSkipVerify=true', '--providers.docker.tls.insecureskipverify']))),
      ['tls-insecure-skip-verify --providers.docker.tls.insecureskipverify', 'tls-insecure-skip-verify --serversTransport.insecureSkipVerify']);
  });

  it('accepts options that are off, overridden or set from a variable', () => {
    assert.deepEqual(diagnose(compose(proxy(['--api.insecure=false', '--serversTransport.insecureSkipVerify=${SKIP:-false}']))), []);
    assert.deepEqual(diagnose(compose(proxy(['--api.insecure=true', '--api.insecure=false']))), []);
  });

  it('checks each Traefik service on its own', () => {
    const second = proxy(['--api.insecure=true']).replace('proxy', 'internal');
    assert.deepEqual(diagnose(compose(proxy(['--api.insecure=false']), second)), ['sec-dashboard-insecure --api.insecure']);
  });

  it('reports an HTTP entryPoint without a redirect in its options or in the labels', () => {
    const ports = ['--entrypoints.web.address=:80', '--entrypoints.websecure.address=:443'];
    assert.deepEqual(diagnose(compose(proxy(ports))), ['sec-http-no-redirect --entrypoints.web.address']);
    assert.deepEqual(diagnose(compose(proxy([...ports, '--entrypoints.web.http.redirections.entrypoint.to=websecure']))), []);
    assert.deepEqual(diagnose(compose(proxy(ports), app('middlewares=https-redirect@file'))), []);
    assert.deepEqual(diagnose(compose(proxy(ports, 'labels:', '  - traefik.http.middlewares.tls.redirectscheme.scheme=https'))), []);
  });

  it('resolves the entryPoints and certificate resolvers of routers', () => {
    const flags = ['--entryPoints.websecure.address=:443', RESOLVER];
    assert.deepEqual(diagnose(compose(proxy(flags), TYPOS)), UNDEFINED);
    assert.deepEqual(diagnose(compose(proxy(flags), app('entrypoints=websecure,traefik', 'tls.certresolver=le'))), []);
    assert.deepEqual(diagnose(compose(proxy(flags), app('entrypoints=${ENTRYPOINT}', 'tls.certresolver=$RESOLVER'))), []);
  });

  it('reports no undefined name when some option of a Traefik is unknown', () => {
    const flags = ['--entryPoints.websecure.address=:443', RESOLVER];
    for (const flag of ['--entryPoints.${NAME}.address=:81', '--entryPoints.{{ name }}.address=:81', '${EXTRA_FLAGS}', '--configFile=/etc/proxy.yml']) {
      assert.deepEqual(diagnose(compose(proxy([...flags, flag]), TYPOS)), [], flag);
    }
    for (const other of ['    image: traefik:v3.8\n', '    image: traefik:v3.9.0-rc1\n    command: [--entryPoints.lan.address=:81]\n']) {
      assert.deepEqual(diagnose(compose(proxy(flags), `  other:\n${other}`, TYPOS)), [], other);
    }
  });

  it('ignores flags when a static configuration file is mounted, as Traefik does', () => {
    const flags = ['--api.insecure=true', '--foo.bar=1', '--entryPoints.websecure.address=:443'];
    for (const mount of [
      ['volumes:', '  - ./traefik.yml:/etc/traefik/traefik.yml:ro'],
      ['volumes:', '  - ${CONFIG:-./traefik}/traefik.toml:/traefik.toml'],
      ['volumes:', '  - type: bind', '    source: ./proxy.yml', '    target: /etc/traefik/traefik.yaml'],
      ['configs:', '  - source: proxy', '    target: /etc/traefik/traefik.yml'],
    ]) {
      assert.deepEqual(diagnose(compose(proxy(flags, ...mount), TYPOS)), [], mount.join('\n'));
    }
    assert.deepEqual(diagnose(compose(proxy(['--api.insecure=true'], 'volumes:', '  - ./dynamic:/etc/traefik/dynamic'))), ['sec-dashboard-insecure --api.insecure']);
  });
});

const APR1 = 'admin:$apr1$H6uskkkW$IgXLP6ewTrSuBkTrqE8wj/';
const BCRYPT = 'admin:$2y$05$abcdefghijklmnopqrstuuJ1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p';
const escaped = (users: string): string => users.replaceAll('$', '$$$$');

describe('password hashes in Compose labels', () => {
  const key = 'traefik.http.middlewares.auth.basicauth.users';
  const labels = (line: string): string => `services:\n  app:\n    image: nginx\n    labels:\n      ${line}\n`;

  function fix(text: string): string {
    const document = TextDocument.create(URI, 'yaml', 1, text);
    const state = analyzeDocument(document);
    const diagnostics = validateDocument(state, DEFAULT_SETTINGS, collectWorkspaceDefinitions([state]), ['/workspace']);
    assert.deepEqual(diagnostics.map(({ code }) => code), ['traefik-unescaped-hash']);
    const actions = provideCodeActions(state, document, diagnostics[0].range, diagnostics);
    assert.equal(actions.length, 1);
    assert.deepEqual(actions[0].diagnostics, diagnostics);
    return TextDocument.applyEdits(document, actions[0].edit!.changes![URI]);
  }

  it('escapes hashes that Compose would break', () => {
    for (const users of [APR1, BCRYPT, `${APR1},${BCRYPT}`]) {
      for (const label of [`- ${key}=USERS`, `- "${key}=USERS"`, `- '${key}=USERS' # login`, `${key}: USERS`, `${key}: "USERS"`]) {
        const fixed = fix(labels(label.replace('USERS', () => users)));
        assert.equal(fixed, labels(label.replace('USERS', () => escaped(users))));
        assert.deepEqual(diagnose(fixed), []);
      }
    }
  });

  it('completes a partial escape and leaves the rest of the label alone', () => {
    const partial = 'admin:$$apr1$H6uskkkW$$IgXLP6ewTrSuBkTrqE8wj/';
    assert.equal(fix(labels(`- "${key}=\${MORE},${partial}"`)), labels(`- "${key}=\${MORE},${escaped(APR1)}"`));
    assert.equal(fix(labels(`- "${key}=\${USERS:-${APR1}}"`)), labels(`- "${key}=\${USERS:-${escaped(APR1)}}"`));
  });

  it('accepts variables, escaped hashes and a "$" that Compose keeps', () => {
    for (const users of ['${USERS}', '$USERS', 'admin:${HASH}', 'admin:$HASH', '${USERS:?missing}', `\${USERS:-${escaped(APR1)}}`,
      'admin:$$apr1$$${SALT}$$${HASH}', 'admin:$$apr1$$$SALT$$$HASH', escaped(APR1), escaped(BCRYPT), 'admin:{SHA}0DPiKuNIrrVmD8IUCuw1hQxNqZc=',
      'admin:$2y$05$$abcdefghijklmnopqrstuuJ1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p']) {
      assert.deepEqual(diagnose(labels(`- "${key}=${users}"`)), [], users);
    }
  });

  it('does not check files that Compose does not read', () => {
    const text = `http:\n  middlewares:\n    auth:\n      basicAuth:\n        users:\n          - "${APR1}"\n`;
    const state = analyzeDocument(TextDocument.create('file:///workspace/dynamic.yml', 'yaml', 1, text));
    assert.deepEqual(validateDocument(state, DEFAULT_SETTINGS, collectWorkspaceDefinitions([state]), ['/workspace']), []);
  });
});
