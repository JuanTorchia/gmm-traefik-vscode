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
