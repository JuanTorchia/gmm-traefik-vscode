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

  it('raises no unknown-key warnings for dynamic, label or Middleware CRD fixtures', () => {
    const findings: string[] = [];
    let middlewareFields = 0;
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      if (isGatewayYaml(text)) continue;
      const state = analyzeDocument(TextDocument.create(`file:///corpus/${encodeURIComponent(virtualName(file))}`, 'yaml', 1, text));
      if (state.kind === 'static' || state.kind === 'none') continue;
      middlewareFields += state.properties.filter((property) => /middleware/i.test(property.resourceKind ?? '') || property.path.includes('middlewares')).length;
      for (const diagnostic of validateDocument(state, DEFAULT_SETTINGS, collectWorkspaceDefinitions([state]), ['/corpus'])) {
        if (diagnostic.code !== 'traefik-unknown-key' && diagnostic.code !== 'traefik-wrong-version') continue;
        findings.push(`${path.relative(corpusRoot, file).split(path.sep).join('/')}: ${diagnostic.message}`);
      }
    }
    assert.ok(middlewareFields > 300, `Only ${middlewareFields} middleware fields in the corpus`);
    // Traefik's own integration test sets a bogus label on purpose.
    assert.deepEqual(findings, ['integration/resources/compose/docker.yml: Unknown Traefik label “traefik.random.value”.']);
  });

  it('raises no warnings for the command flags of upstream Compose files', () => {
    const findings: string[] = [];
    let flags = 0;
    for (const file of files) {
      const state = analyzeDocument(TextDocument.create(`file:///corpus/${encodeURIComponent(virtualName(file))}`, 'yaml', 1, fs.readFileSync(file, 'utf8')));
      flags += state.commandFlags.length;
      findings.push(...validateDocument({ ...state, properties: [], resources: [] }, { ...DEFAULT_SETTINGS, securityLint: false }, collectWorkspaceDefinitions([]), ['/corpus']).map(({ message }) => `${virtualName(file)}: ${message}`));
    }
    assert.ok(flags > 20, `Only ${flags} command flags in the corpus`);
    assert.deepEqual(findings, []);
  });

  it('raises only the expected lint, reference and hash warnings for upstream Compose files', () => {
    const codes = /^(?:tls-|sec-|traefik-undefined-(?:entrypoint|certresolver)|traefik-unescaped-hash)/;
    const findings = files.flatMap((file) => {
      const state = analyzeDocument(TextDocument.create(`file:///corpus/${encodeURIComponent(virtualName(file))}`, 'yaml', 1, fs.readFileSync(file, 'utf8')));
      if (state.kind !== 'compose') return [];
      return validateDocument(state, DEFAULT_SETTINGS, collectWorkspaceDefinitions([state]), ['/corpus'])
        .filter(({ code }) => codes.test(String(code)))
        .map(({ code, range }) => `${path.relative(corpusRoot, file).split(path.sep).join('/')}:${range.start.line + 1} ${code}`);
    });
    const guides = 'docs/content/user-guides/docker-compose';
    // The guides expose the API on purpose. Traefik's test runner reads access_log.yml without Compose, which would break its hash.
    assert.deepEqual(findings.sort(), [
      `${guides}/acme-dns/docker-compose.yml:11 sec-http-no-redirect`,
      `${guides}/acme-dns/docker-compose.yml:8 sec-dashboard-insecure`,
      `${guides}/acme-dns/docker-compose_secrets.yml:18 sec-dashboard-insecure`,
      `${guides}/acme-dns/docker-compose_secrets.yml:21 sec-http-no-redirect`,
      `${guides}/acme-http/docker-compose.yml:11 sec-http-no-redirect`,
      `${guides}/acme-http/docker-compose.yml:8 sec-dashboard-insecure`,
      `${guides}/acme-tls/docker-compose.yml:8 sec-dashboard-insecure`,
      `${guides}/basic-example/docker-compose.yml:8 sec-dashboard-insecure`,
      'integration/resources/compose/access_log.yml:42 traefik-unescaped-hash',
    ]);
  });

  it('raises missing rule or service warnings only for HTTP routers without a rule', () => {
    const findings: string[] = [];
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      if (isGatewayYaml(text)) continue;
      const state = analyzeDocument(TextDocument.create(`file:///corpus/${encodeURIComponent(virtualName(file))}`, 'yaml', 1, text));
      for (const diagnostic of validateDocument(state, DEFAULT_SETTINGS, collectWorkspaceDefinitions([state]), ['/corpus'])) {
        if (diagnostic.code !== 'traefik-router-rule' && diagnostic.code !== 'traefik-router-service') continue;
        findings.push(`${path.relative(corpusRoot, file).split(path.sep).join('/')}: ${diagnostic.message}`);
      }
    }
    // Traefik's file provider loading tests define HTTP routers with only a service.
    const directory = 'pkg/provider/file/fixtures/yaml';
    assert.deepEqual(findings.sort(), [
      `${directory}/dir01_file01.yml: Router “router1” has no rule.`,
      `${directory}/dir01_file01.yml: Router “router2” has no rule.`,
      `${directory}/simple_file_01.yml: Router “router1” has no rule.`,
      `${directory}/simple_file_01.yml: Router “router2” has no rule.`,
      `${directory}/simple_file_01.yml: Router “router3” has no rule.`,
      `${directory}/template_file.yml: Router “routertemplate” has no rule.`,
      `${directory}/template_in_directory_file01.yml: Router “routertemplate” has no rule.`,
    ]);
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
