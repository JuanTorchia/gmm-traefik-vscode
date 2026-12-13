import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { pathToFileURL } from 'node:url';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { analyzeDocument } from '../server/src/analyzer';
import { AnalyzedDocument, DEFAULT_SETTINGS } from '../server/src/model';
import { collectWorkspaceDefinitions } from '../server/src/providers';
import { validateDocument } from '../server/src/validator';
import { loadDynamicWorkspace } from '../server/src/workspaceIndex';

const directory = path.join(__dirname, 'fixtures', 'file-provider-directory');

function openRouters(): AnalyzedDocument {
  const file = path.join(directory, 'routers.yml');
  return analyzeDocument(TextDocument.create(pathToFileURL(file).toString(), 'yaml', 1, fs.readFileSync(file, 'utf8')));
}

describe('file provider directory', () => {
  it('reports references as undefined when only the open document is known', () => {
    const routers = openRouters();
    const codes = validateDocument(routers, DEFAULT_SETTINGS, collectWorkspaceDefinitions([routers]), [directory]).map((diagnostic) => diagnostic.code);
    assert.deepEqual(codes.sort(), ['traefik-undefined-middleware', 'traefik-undefined-service']);
  });

  it('resolves services and middlewares defined in sibling files that are not open', () => {
    const routers = openRouters();
    const indexed = loadDynamicWorkspace([directory]);
    assert.deepEqual(indexed.map((document) => path.basename(new URL(document.uri).pathname)).sort(), ['middlewares.yml', 'routers.yml', 'services.yml']);
    const others = indexed.filter((document) => document.uri !== routers.uri);
    assert.deepEqual(validateDocument(routers, DEFAULT_SETTINGS, collectWorkspaceDefinitions([routers, ...others]), [directory]), []);
  });

  it('indexes TOML dynamic files and ignores ordinary YAML, oversized files and skipped folders', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'traefik-index-'));
    try {
      fs.writeFileSync(path.join(root, 'services.toml'), '[http.services.api.loadBalancer]\n  [[http.services.api.loadBalancer.servers]]\n    url = "http://127.0.0.1:9000"\n');
      fs.writeFileSync(path.join(root, 'config.yml'), 'name: app\ndatabase:\n  host: localhost\n');
      fs.writeFileSync(path.join(root, 'huge.yml'), `http:\n  services:\n    huge:\n      loadBalancer: {}\n#${'x'.repeat(2 * 1024 * 1024)}\n`);
      fs.mkdirSync(path.join(root, 'node_modules'));
      fs.writeFileSync(path.join(root, 'node_modules', 'dep.yml'), 'http:\n  services:\n    dep:\n      loadBalancer: {}\n');
      const definitions = collectWorkspaceDefinitions(loadDynamicWorkspace([root]));
      assert.deepEqual([...(definitions.services.get('http') ?? [])], ['api']);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
