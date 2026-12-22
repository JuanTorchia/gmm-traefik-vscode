import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Diagnostic } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { analyzeDocument } from '../server/src/analyzer';
import { isDynamicYaml } from '../server/src/dynamicYaml';
import { AnalyzedDocument, DEFAULT_SETTINGS, TraefikResource } from '../server/src/model';
import { collectWorkspaceDefinitions, provideHover } from '../server/src/providers';
import { validateDocument } from '../server/src/validator';

function analyze(text: string): AnalyzedDocument {
  return analyzeDocument(TextDocument.create('file:///workspace/config.yml', 'yaml', 1, text));
}

function validate(state: AnalyzedDocument): Diagnostic[] {
  return validateDocument(state, DEFAULT_SETTINGS, collectWorkspaceDefinitions([state]), ['/workspace']);
}

function fixture(name: string): string {
  return fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
}

function router(state: AnalyzedDocument, name: string): TraefikResource {
  const found = state.resources.find((resource) => resource.type === 'routers' && resource.name === name);
  assert.ok(found, name);
  return found;
}

describe('dynamic YAML detection', () => {
  for (const name of ['home-assistant-configuration.yaml', 'nuclei-template.yaml']) {
    it(`does not claim ${name}`, () => {
      const state = analyze(fixture(`foreign/${name}`));
      assert.equal(state.kind, 'none');
      assert.deepEqual(validate(state), []);
    });
  }

  it('requires the section to be a direct child of its root key', () => {
    for (const text of [
      'http:\n  client:\n    services:\n      a: 1\n',
      'http:\n  port: 80\nother:\n  routers:\n    a: 1\n',
      'http:\n  port: 80\n---\n  routers:\n    a: 1\n',
      'tls:\n  enabled: true\n  # options:\n',
      'http:\n  options:\n    a: 1\n',
      'http:\n  services: 5\n',
      'app:\n  http:\n    routers:\n      a: 1\n',
    ]) assert.equal(isDynamicYaml(text), false, text);
  });

  it('keeps claiming real dynamic configuration', () => {
    for (const text of [
      'http:\n  routers:\n    a: {}\n',
      'http:\r\n  services:\r\n    a: {}\r\n',
      'http:\n\n# comment\n    # comment\n  middlewares:\n    a: {}\n',
      'http: # comment\n  serversTransports: # comment\n    a: {}\n',
      'tcp:\n  routers:\n    a: {}\n',
      'udp:\n  services:\n    a: {}\n',
      'tls:\n  certificates:\n  - certFile: a.pem\n',
      'tls:\n  options:\n    default: {}\n',
      'tls:\n  stores:\n    default: {}\n',
      'http:\n  unknown:\n    a: 1\n  routers:\n    a: {}\n',
      'http:\n{{- if .Values.enabled }}\n  {{- /* note\nmore */}}\n  routers:\n    a: {}\n{{- end }}\n',
      '"http":\n  \'routers\':\n    a: {}\n',
      'http: { routers: { a: {} } }\n',
      'http:\n  routers: { a: {} }\n',
    ]) assert.equal(isDynamicYaml(text), true, text);
  });

  it('analyzes quoted root keys and flow mappings', () => {
    for (const text of [
      '"http":\n  routers:\n    a:\n      rul: x\n',
      'http: { routers: { a: { rul: x } } }\n',
    ]) assert.ok(validate(analyze(text)).some((diagnostic) => diagnostic.code === 'traefik-unknown-key'), text);
  });
});

describe('YAML aliases and merge keys', () => {
  it('accepts merge keys without diagnostics', () => {
    assert.deepEqual(validate(analyze(fixture('merge-keys.yml'))), []);
  });

  it('inherits merged fields and lets explicit keys win', () => {
    const state = analyze(fixture('merge-keys.yml'));
    for (const name of ['other', 'combined', 'nested', 'inherited', 'copy']) {
      assert.deepEqual(router(state, name).properties.get('service')?.map((property) => property.valueText), ['app'], name);
    }
    assert.deepEqual(router(state, 'other').properties.get('rule')?.map((property) => property.valueText), ['Host(`other.example.com`)']);
    assert.deepEqual(router(state, 'inherited').properties.get('entrypoints')?.[0].value, ['websecure']);
    assert.equal(router(state, 'inherited').properties.get('priority')?.[0].value, 20);
  });

  it('reports problems in inherited fields at the alias', () => {
    const text = 'http:\n  routers:\n    base: &base\n      rule: Host(`a`)\n      service: missing\n    other:\n      <<: *base\n      rule: Host(`b`)\n';
    const document = TextDocument.create('file:///workspace/config.yml', 'yaml', 1, text);
    const ranges = validate(analyze(text)).map((diagnostic) => document.getText(diagnostic.range));
    assert.deepEqual(ranges, ['missing', '*base']);
  });

  it('does not describe an inherited field when hovering the alias', () => {
    const state = analyze(fixture('merge-keys.yml'));
    const line = state.text.split('\n').findIndex((candidate) => candidate.includes('<<: *base'));
    assert.equal(provideHover(state, { line, character: 12 }, DEFAULT_SETTINGS), undefined);
  });

  it('keeps reporting a quoted or unresolvable merge key', () => {
    for (const merge of ['"<<": { service: app }', '<<: *missing', '<<: text']) {
      const text = `http:\n  routers:\n    a:\n      ${merge}\n      rule: Host(\`a\`)\n`;
      assert.ok(validate(analyze(text)).some((diagnostic) => diagnostic.code === 'traefik-unknown-key'), merge);
    }
  });

  it('survives self-referencing and exponentially nested aliases', { timeout: 10_000 }, () => {
    validate(analyze('http: &root\n  routers: &routers\n    a: *root\n    b:\n      <<: *routers\n'));
    const levels = Array.from({ length: 30 }, (_, level) => `  l${level + 1}: &l${level + 1} { a: *l${level}, b: *l${level}, c: *l${level} }`);
    validate(analyze(`http:\n  routers:\n    r: {}\n  l0: &l0 { a: 1 }\n${levels.join('\n')}\n`));
  });
});
