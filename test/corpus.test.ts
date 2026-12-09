import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { analyzeDocument } from '../server/src/analyzer';
import { isGatewayYaml, scanGatewayDocument, validateGatewayDocument } from '../server/src/gateway';
import { DEFAULT_SETTINGS } from '../server/src/model';
import { collectWorkspaceDefinitions } from '../server/src/providers';
import { validateDocument } from '../server/src/validator';

const corpusRoot = path.join(__dirname, 'fixtures', 'corpus', 'traefik-upstream');

function filesBelow(directory: string): string[] {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(directory, entry.name);
    return entry.isDirectory() ? filesBelow(target) : /\.ya?ml$/i.test(entry.name) ? [target] : [];
  });
}

function virtualName(file: string): string {
  const relative = path.relative(corpusRoot, file).split(path.sep).join('/');
  if (relative === 'traefik.sample.yml' || relative.includes('static-configuration')) return 'traefik.yml';
  if (relative.includes('/compose/') || /docker-compose[^/]*\.ya?ml$/i.test(relative)) return 'docker-compose.yml';
  if (relative.includes('provider/file/') || relative.includes('dynamic-configuration/file.yaml')) return 'dynamic.yml';
  return path.basename(file);
}

describe('upstream Traefik corpus', () => {
  const files = filesBelow(corpusRoot);

  it('contains the pinned real-world corpus', () => {
    assert.equal(files.length, 126);
  });

  it('parses and validates every fixture without exceptions or syntax diagnostics', () => {
    let analyzed = 0;
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      const name = virtualName(file);
      const document = TextDocument.create(`file:///corpus/${encodeURIComponent(name)}`, 'yaml', 1, text);
      if (isGatewayYaml(text)) {
        const state = scanGatewayDocument(document);
        validateGatewayDocument(state, [state]);
        assert.ok(state.resources.length > 0, path.relative(corpusRoot, file));
        analyzed += 1;
        continue;
      }
      const state = analyzeDocument(document);
      assert.deepEqual(state.syntaxDiagnostics, [], path.relative(corpusRoot, file));
      validateDocument(state, DEFAULT_SETTINGS, collectWorkspaceDefinitions([state]), ['/corpus']);
      if (state.kind !== 'none') analyzed += 1;
    }
    assert.ok(analyzed >= 70, `Only ${analyzed} fixtures reached a Traefik analyzer`);
  });

  it('analyzes and validates a file larger than 5,000 lines in under one second', { timeout: 1_000 }, () => {
    const services = Array.from({ length: 1_000 }, (_, index) => `  app${index}:\n    image: nginx\n    labels:\n      - traefik.http.routers.app${index}.rule=Host(\`app${index}.example.com\`)\n      - traefik.http.routers.app${index}.service=app${index}\n      - traefik.http.services.app${index}.loadbalancer.server.port=80`).join('\n');
    const text = `services:\n${services}\n`;
    assert.ok(text.split('\n').length > 5_000);
    const document = TextDocument.create('file:///corpus/docker-compose.yml', 'yaml', 1, text);
    const started = performance.now();
    const state = analyzeDocument(document);
    const diagnostics = validateDocument(state, DEFAULT_SETTINGS, collectWorkspaceDefinitions([state]), ['/corpus']);
    assert.ok(performance.now() - started < 1_000);
    assert.deepEqual(diagnostics, []);
  });
});
