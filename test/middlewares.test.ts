import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Position } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { analyzeDocument } from '../server/src/analyzer';
import { getEntries } from '../server/src/catalog';
import { DEFAULT_SETTINGS, ServerSettings } from '../server/src/model';
import { collectWorkspaceDefinitions, provideCompletions, provideHover } from '../server/src/providers';
import { validateDocument } from '../server/src/validator';

const fixture = (name: string): string => fs.readFileSync(path.join(__dirname, 'fixtures', 'middlewares', name), 'utf8');

function open(name: string, text: string): TextDocument {
  return TextDocument.create(`file:///workspace/${name}`, name.endsWith('.toml') ? 'toml' : 'yaml', 1, text);
}

function unknownKeys(name: string, text: string, overrides: Partial<ServerSettings> = {}): string[] {
  const state = analyzeDocument(open(name, text));
  return validateDocument(state, { ...DEFAULT_SETTINGS, ...overrides }, collectWorkspaceDefinitions([state]), ['/workspace'])
    .filter((diagnostic) => diagnostic.code === 'traefik-unknown-key' || diagnostic.code === 'traefik-wrong-version')
    .map((diagnostic) => text.split('\n')[diagnostic.range.start.line].slice(diagnostic.range.start.character, diagnostic.range.end.character));
}

function completeAt(name: string, text: string): string[] {
  const lines = text.split('\n');
  const position = Position.create(lines.length - 1, lines.at(-1)!.length);
  const document = open(name, text);
  return provideCompletions(analyzeDocument(document), document, position, DEFAULT_SETTINGS).map((item) => item.label);
}

function hoverAt(name: string, text: string, needle: string): string | undefined {
  const document = open(name, text);
  const offset = text.indexOf(needle);
  const hover = provideHover(analyzeDocument(document), document.positionAt(offset + 1), DEFAULT_SETTINGS);
  return hover && typeof hover.contents === 'object' && 'value' in hover.contents ? hover.contents.value : undefined;
}

describe('Traefik v3 middleware catalog', () => {
  it('reports misspelled middleware options in file-provider YAML and TOML', () => {
    assert.deepEqual(unknownKeys('dynamic.yml', fixture('dynamic-typos.yml')), ['userz', 'adress']);
    assert.deepEqual(unknownKeys('dynamic.toml', fixture('dynamic-typos.toml')), ['userz', 'adress']);
  });

  it('reports misspelled middleware options in Docker labels', () => {
    assert.deepEqual(unknownKeys('docker-compose.yml', fixture('compose-typos.yml')), [
      'traefik.http.middlewares.auth.basicauth.userz',
      'traefik.http.middlewares.sso.forwardauth.adress',
      'traefik.tcp.middlewares.limit.inflightconn.amout',
    ]);
  });

  it('reports misspelled fields in Middleware and MiddlewareTCP resources', () => {
    assert.deepEqual(unknownKeys('middlewares.yml', fixture('middleware-crd.yml')), ['secrett', 'amout']);
  });

  it('accepts current, deprecated, map and plugin options without false positives', () => {
    assert.deepEqual(unknownKeys('dynamic.yml', fixture('v3-valid.yml')), []);
    assert.deepEqual(unknownKeys('middlewares.yml', fixture('v3-valid-crd.yml')), []);
  });

  it('flags v3-only middleware options when targeting v2.11', () => {
    const diagnostics = unknownKeys('dynamic.yml', 'http:\n  middlewares:\n    stream:\n      buffering:\n        disableRequestBuffer: true\n', { version: '2.11' });
    assert.deepEqual(diagnostics, ['disableRequestBuffer']);
  });

  it('completes middleware options with their documented casing', () => {
    const forwardAuth = completeAt('dynamic.yml', 'http:\n  middlewares:\n    sso:\n      forwardAuth:\n        ');
    assert.ok(forwardAuth.includes('maxResponseBodySize'), forwardAuth.join(', '));
    assert.ok(forwardAuth.includes('authSigninURL'));
    const retry = completeAt('dynamic.yml', 'http:\n  middlewares:\n    retries:\n      retry:\n        ');
    assert.ok(['status', 'timeout', 'disableRetryOnNetworkError'].every((option) => retry.includes(option)), retry.join(', '));
    const middlewares = completeAt('dynamic.yml', 'http:\n  middlewares:\n    record:\n      ');
    assert.ok(middlewares.includes('tap') && middlewares.includes('basicAuth'), middlewares.join(', '));
  });

  it('completes middleware label segments', () => {
    const labels = completeAt('docker-compose.yml', 'services:\n  app:\n    labels:\n      - traefik.http.middlewares.auth.basicauth.');
    assert.deepEqual(labels, ['headerfield', 'realm', 'removeheader', 'users', 'usersfile']);
  });

  it('completes Middleware CRD fields with Kubernetes casing', () => {
    const text = 'apiVersion: traefik.io/v1alpha1\nkind: Middleware\nmetadata:\n  name: sso\nspec:\n  forwardAuth:\n    ';
    const fields = completeAt('middlewares.yml', text);
    assert.ok(fields.includes('maxResponseBodySize') && fields.includes('authResponseHeaders'), fields.join(', '));
    assert.deepEqual(completeAt('route.yml', 'apiVersion: traefik.io/v1alpha1\nkind: IngressRoute\nspec:\n  '), []);
  });

  it('shows the official description on hover', () => {
    const yaml = hoverAt('dynamic.yml', fixture('v3-valid.yml'), 'maxResponseBodySize');
    assert.match(yaml ?? '', /reference\/routing-configuration\/http\/middlewares\/forwardauth/);
    const label = hoverAt('docker-compose.yml', 'services:\n  app:\n    labels:\n      - traefik.http.middlewares.auth.basicauth.realm=internal\n', 'traefik.http');
    assert.match(label ?? '', /realm for the authentication/);
    const crd = hoverAt('middlewares.yml', fixture('v3-valid-crd.yml'), 'statusRewrites') ?? hoverAt('middlewares.yml', fixture('v3-valid-crd.yml'), 'query');
    assert.match(crd ?? '', /kubernetes\/crd/);
  });

  it('keeps v2.11 and v3.8 middleware coverage at parity', () => {
    const count = (version: ServerSettings['version']): number => getEntries(version, 'dynamic')
      .filter((entry) => /^(?:http|tcp)\.middlewares\._name_\.[^.]+\.[^*]/.test(entry.path)).length;
    assert.ok(count('3.8') >= count('2.11'), `${count('3.8')} < ${count('2.11')}`);
  });
});
