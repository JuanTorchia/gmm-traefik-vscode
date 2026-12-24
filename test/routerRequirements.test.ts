import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { analyzeDocument } from '../server/src/analyzer';
import { AnalyzedDocument, DEFAULT_SETTINGS, ServerSettings } from '../server/src/model';
import { collectWorkspaceDefinitions } from '../server/src/providers';
import { validateDocument } from '../server/src/validator';

const fixtures = path.join(__dirname, 'fixtures');

function analyze(name: string, text: string): AnalyzedDocument {
  return analyzeDocument(TextDocument.create(`file:///workspace/${name}`, name.endsWith('.toml') ? 'toml' : 'yaml', 1, text));
}

function requirementFindings(state: AnalyzedDocument, others: AnalyzedDocument[] = [], version: ServerSettings['version'] = '3.8'): string[] {
  return validateDocument(state, { ...DEFAULT_SETTINGS, version }, collectWorkspaceDefinitions([state, ...others]), ['/workspace'])
    .filter((diagnostic) => diagnostic.code === 'traefik-router-rule' || diagnostic.code === 'traefik-router-service')
    .map((diagnostic) => String(diagnostic.message));
}

function router(name: string, ...fields: string[]): string {
  return `http:\n  routers:\n    ${name}:\n      rule: PathPrefix(\`/${name}\`)\n${fields.map((field) => `      ${field}\n`).join('')}`;
}

describe('required router fields', () => {
  for (const file of ['traefik-v3.8-reference/dynamic-file.yaml', 'traefik-v3.8-reference/dynamic-file.toml', 'multi-layer-routing.yml', 'multi-layer-routing.toml', 'official-file.yml', 'corpus/traefik-upstream/docs/content/reference/dynamic-configuration/file.yaml']) {
    it(`reports nothing for ${file}`, () => {
      const state = analyze(`dynamic${path.extname(file)}`, fs.readFileSync(path.join(fixtures, file), 'utf8'));
      assert.ok(state.resources.some((resource) => resource.type === 'routers'));
      assert.deepEqual(requirementFindings(state), []);
    });
  }

  it('does not ask UDP routers for a rule but still asks for a service', () => {
    assert.deepEqual(requirementFindings(analyze('dynamic.yml', 'udp:\n  routers:\n    dns:\n      entryPoints: [dns]\n')), ['Router “dns” has no service.']);
  });

  it('still asks HTTP and TCP routers for a rule', () => {
    for (const protocol of ['http', 'tcp']) {
      assert.deepEqual(requirementFindings(analyze('dynamic.yml', `${protocol}:\n  routers:\n    app:\n      service: app\n`)), ['Router “app” has no rule.']);
    }
  });

  it('finds the children of a parent router in another file', () => {
    const parent = analyze('parent.yml', router('api'));
    for (const reference of ['api', 'API', 'api@file']) {
      assert.deepEqual(requirementFindings(parent, [analyze('child.yml', router('child', 'service: app', `parentRefs: ["${reference}"]`))]), [], reference);
    }
    assert.deepEqual(requirementFindings(parent, [analyze('child.yml', router('child', 'service: app', 'parentRefs: ["api@redis"]'))]), ['Router “api” has no service.']);
  });

  it('still asks leaf and standalone routers for a service', () => {
    const text = `${router('api')}    leaf:\n      rule: Path(\`/leaf\`)\n      parentRefs:\n        - api\n    alone:\n      rule: Path(\`/alone\`)\n`;
    assert.deepEqual(requirementFindings(analyze('dynamic.yml', text)), ['Router “leaf” has no service.', 'Router “alone” has no service.']);
  });

  it('does not let a router be its own parent', () => {
    assert.deepEqual(requirementFindings(analyze('dynamic.yml', router('api', 'parentRefs: [api]'))), ['Router “api” has no service.']);
  });

  it('keeps asking for a service in 2.11, which has no multi-layer routing', () => {
    const text = `${router('api')}    leaf:\n      rule: Path(\`/leaf\`)\n      service: app\n      parentRefs: [api]\n`;
    assert.deepEqual(requirementFindings(analyze('dynamic.yml', text), [], '2.11'), ['Router “api” has no service.']);
  });
});
