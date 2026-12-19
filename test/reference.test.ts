import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { analyzeDocument } from '../server/src/analyzer';
import { DEFAULT_SETTINGS, ServerSettings } from '../server/src/model';
import { collectWorkspaceDefinitions, provideHover } from '../server/src/providers';
import { validateDocument } from '../server/src/validator';

const referenceRoot = path.join(__dirname, 'fixtures', 'traefik-v3.8-reference');

function catalogFindings(name: string, text: string, version: ServerSettings['version'] = '3.8'): string[] {
  const state = analyzeDocument(TextDocument.create(`file:///workspace/${name}`, 'yaml', 1, text));
  assert.notEqual(state.kind, 'none', name);
  return validateDocument(state, { ...DEFAULT_SETTINGS, version }, collectWorkspaceDefinitions([state]), ['/workspace'])
    .filter((diagnostic) => diagnostic.code === 'traefik-unknown-key' || diagnostic.code === 'traefik-wrong-version')
    .map((diagnostic) => `${diagnostic.range.start.line + 1}: ${diagnostic.message}`);
}

function compose(labels: string[]): string {
  return `services:\n  app:\n    image: app\n    labels:\n${labels.map((label) => `      - "${label}"`).join('\n')}\n`;
}

function reference(file: string): string {
  return fs.readFileSync(path.join(referenceRoot, file), 'utf8');
}

describe('official Traefik v3.8 reference files', () => {
  it('accepts every label of docker-labels.yml', () => {
    const labels = [...reference('docker-labels.yml').matchAll(/^- "([^"]+)"$/gm)].map((match) => match[1]);
    assert.ok(labels.length > 250, `Only ${labels.length} labels`);
    assert.deepEqual(catalogFindings('docker-compose.yml', compose(labels)), []);
  });

  it('accepts the static configuration reference', () => {
    assert.deepEqual(catalogFindings('traefik.yml', reference('static-file.yaml')), []);
  });

  it('accepts the dynamic configuration reference', () => {
    assert.deepEqual(catalogFindings('dynamic.yml', reference('dynamic-file.yaml')), []);
  });
});

function tomlFindings(name: string, text: string): string[] {
  const state = analyzeDocument(TextDocument.create(`file:///workspace/${name}`, 'toml', 1, text));
  assert.notEqual(state.kind, 'none', name);
  return validateDocument(state, DEFAULT_SETTINGS, collectWorkspaceDefinitions([state]), ['/workspace'])
    .filter((diagnostic) => ['traefik-unknown-key', 'traefik-wrong-version', 'traefik-syntax'].includes(String(diagnostic.code))
      || (String(diagnostic.code).startsWith('traefik-undefined-') && /[[\]"]/.test(String(diagnostic.message))))
    .map((diagnostic) => `${diagnostic.range.start.line + 1}: ${diagnostic.message}`);
}

describe('official Traefik v3.8 TOML reference files', () => {
  it('accepts the static configuration reference', () => {
    // The generated v3.8 file defines [core] twice, which TOML forbids and Traefik rejects.
    const text = reference('static-file.toml');
    for (const finding of tomlFindings('traefik.toml', text)) assert.match(finding, /^\d+: Defining a key multiple times is invalid$/);
    assert.deepEqual(tomlFindings('traefik.toml', text.replace(/\n\[core\]\n\s+defaultRuleSyntax = "foobar"\n(?![^]*\n\[core\]\n)/, '\n')), []);
  });

  it('accepts the dynamic configuration reference', () => {
    assert.deepEqual(tomlFindings('dynamic.toml', reference('dynamic-file.toml')), []);
  });

  it('indexes arrays of tables', () => {
    const text = '[http.services.s.loadBalancer]\n[[http.services.s.loadBalancer.servers]]\nurl = "http://a"\n[[http.services.s.loadBalancer.servers]]\nurl = "http://b"\n';
    assert.deepEqual(tomlFindings('dynamic.toml', text), []);
    const state = analyzeDocument(TextDocument.create('file:///workspace/dynamic.toml', 'toml', 1, text));
    assert.deepEqual(
      state.properties.filter((property) => property.path.at(-1) === 'url').map((property) => property.path.join('.')),
      ['http.services.s.loadbalancer.servers.0.url', 'http.services.s.loadbalancer.servers.1.url'],
    );
  });

  it('splits array values into references', () => {
    const text = (middlewares: string): string => `[http.routers.r]\nrule = "Host(\`a\`)"\nservice = "s"\nmiddlewares = ${middlewares}\n[http.services.s.loadBalancer]\n[[http.services.s.loadBalancer.servers]]\nurl = "http://a"\n[http.middlewares.h.stripPrefix]\nprefixes = ["/a"]\n`;
    assert.deepEqual(tomlFindings('dynamic.toml', text('["h"]')), []);
    const state = analyzeDocument(TextDocument.create('file:///workspace/dynamic.toml', 'toml', 1, text('["h", "g"]')));
    const messages = validateDocument(state, DEFAULT_SETTINGS, collectWorkspaceDefinitions([state]), ['/workspace'])
      .filter((diagnostic) => diagnostic.code === 'traefik-undefined-middleware')
      .map((diagnostic) => diagnostic.message);
    assert.deepEqual(messages, ['Referenced middleware “g” is not defined in the workspace.']);
  });

  it('parses multi-line arrays', () => {
    const text = '[http.middlewares.ip.ipAllowList]\nsourceRange = [\n  "127.0.0.1/32",\n  "10.0.0.0/8",\n]\n';
    assert.deepEqual(tomlFindings('dynamic.toml', text), []);
    const state = analyzeDocument(TextDocument.create('file:///workspace/dynamic.toml', 'toml', 1, text));
    assert.deepEqual(state.properties.find((property) => property.path.at(-1) === 'sourcerange')?.value, ['127.0.0.1/32', '10.0.0.0/8']);
  });

  it('reports TOML syntax errors at their position', () => {
    const state = analyzeDocument(TextDocument.create('file:///workspace/traefik.toml', 'toml', 1, '[entryPoints.web]\naddress ":80"\n'));
    assert.equal(state.syntaxDiagnostics.length, 1);
    assert.equal(state.syntaxDiagnostics[0].code, 'traefik-syntax');
    assert.equal(state.syntaxDiagnostics[0].range.start.line, 1);
  });
});

describe('Traefik v3.8 options missed by the option tables', () => {
  it('accepts indexed router TLS domain labels and documents them on hover', () => {
    const text = compose([
      'traefik.http.routers.r.tls.certresolver=le',
      'traefik.http.routers.r.tls.domains[0].main=example.com',
      'traefik.http.routers.r.tls.domains[0].sans=*.example.com',
      'traefik.http.routers.r.tls.domains[1].main=example.org',
    ]);
    assert.deepEqual(catalogFindings('docker-compose.yml', text), []);
    const state = analyzeDocument(TextDocument.create('file:///workspace/docker-compose.yml', 'yaml', 1, text));
    assert.ok(provideHover(state, { line: 6, character: 30 }, DEFAULT_SETTINGS));
  });

  it('still reports an unknown field under an indexed label', () => {
    assert.deepEqual(catalogFindings('docker-compose.yml', compose(['traefik.http.routers.r.tls.domains[0].mian=example.com'])), [
      '5: Unknown Traefik label “traefik.http.routers.r.tls.domains[0].mian”.',
    ]);
  });

  it('accepts entry point TLS domains in the static configuration', () => {
    const text = `entryPoints:
  websecure:
    address: ":443"
    http:
      tls:
        certResolver: le
        domains:
          - main: example.com
            sans:
              - "*.example.com"
`;
    assert.deepEqual(catalogFindings('traefik.yml', text), []);
  });

  it('accepts plugin provider settings', () => {
    assert.deepEqual(catalogFindings('traefik.yml', 'providers:\n  plugin:\n    myProvider:\n      pollInterval: 5s\n'), []);
  });

  it('accepts every servers[n] field from the load balancer service reference labels', () => {
    const labels = [
      'traefik.http.services.my-service.loadBalancer.servers[0].url=http://private-ip-server-1/',
      'traefik.http.services.my-service.loadBalancer.servers[0].weight=2',
      'traefik.http.services.my-service.loadBalancer.servers[0].preservePath=true',
    ];
    assert.deepEqual(catalogFindings('docker-compose.yml', compose(labels)), []);
  });

  it('accepts the v3.8 load balancer labels and keeps them out of 2.11', () => {
    const labels = [
      'traefik.http.services.s.loadbalancer.strategy=p2c',
      'traefik.http.services.s.loadbalancer.server.preservepath=true',
      'traefik.http.services.s.loadbalancer.passivehealthcheck.failurewindow=10s',
      'traefik.http.services.s.loadbalancer.passivehealthcheck.maxfailedattempts=3',
    ];
    assert.deepEqual(catalogFindings('docker-compose.yml', compose(labels)), []);
    assert.equal(catalogFindings('docker-compose.yml', compose(labels), '2.11').length, labels.length);
  });
});
