import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import path from 'node:path';
import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { analyzeDocument, classifyDocument } from '../server/src/analyzer';
import { AnalyzedDocument, DEFAULT_SETTINGS, ServerSettings } from '../server/src/model';
import { collectWorkspaceDefinitions, provideCompletions, provideSymbols } from '../server/src/providers';
import { validateDocument } from '../server/src/validator';

function analyze(name: string, text: string): AnalyzedDocument {
  return analyzeDocument(TextDocument.create(`file:///workspace/${name}`, name.endsWith('.toml') ? 'toml' : 'yaml', 1, text));
}

function validate(name: string, text: string, overrides: Partial<ServerSettings> = {}): Diagnostic[] {
  const state = analyze(name, text);
  return validateDocument(state, { ...DEFAULT_SETTINGS, ...overrides }, collectWorkspaceDefinitions([state]), ['/workspace']);
}

describe('document detection', () => {
  it('does not hijack ordinary YAML', () => {
    const generic = 'name: app\ndatabase:\n  host: localhost\nhttp:\n  timeout: 5\n';
    assert.equal(classifyDocument('/workspace/config.yml', generic), 'none');
    assert.deepEqual(validate('config.yml', generic), []);
  });

  it('does not attach to compose files without Traefik labels', () => {
    const compose = 'services:\n  web:\n    image: nginx\n    labels:\n      app.example: yes\n';
    assert.equal(classifyDocument('/workspace/docker-compose.yml', compose), 'none');
  });

  it('detects only Traefik CRDs in Kubernetes YAML', () => {
    assert.equal(classifyDocument('/workspace/deploy.yml', 'apiVersion: apps/v1\nkind: Deployment\n'), 'none');
    assert.equal(classifyDocument('/workspace/route.yml', 'apiVersion: traefik.io/v1alpha1\nkind: IngressRoute\n'), 'kubernetes');
    assert.equal(classifyDocument('/workspace/note.yml', 'note: apiVersion: traefik.io/v1alpha1\nkind: IngressRoute\n'), 'none');
    assert.equal(classifyDocument('/workspace/note.yml', 'apiVersion: traefik.io/v1alpha1\nnote: kind: IngressRoute\n'), 'none');
  });

  it('extracts Kubernetes identity without backtracking on whitespace', { timeout: 1_000 }, () => {
    const text = `apiVersion: traefik.io/v1alpha1
kind: IngressRoute
metadata:
${' \n'.repeat(20)}  labels:
    app: example
`;
    const state = analyze('route.yml', text);
    assert.equal(state.resources[0]?.name, 'IngressRoute');
  });
});

describe('Kubernetes Gateway provider selection', () => {
  for (const [name, header, selector, gatewayClass] of [
    ['traefik.yml', 'providers:\n  kubernetesGateway:', '    labelSelector: "app=web"', '    gatewayClass: "prod"'],
    ['traefik.toml', '[providers.kubernetesGateway]', 'labelSelector = "app=web"', 'gatewayClass = "prod"'],
  ]) {
    const config = (...options: string[]): string => [header, ...options, ''].join('\n');

    it(`reports one conflict on labelSelector in either order in ${name}`, () => {
      for (const text of [config(selector, gatewayClass), config(gatewayClass, selector)]) {
        const diagnostics = validate(name, text);
        assert.equal(diagnostics.length, 1);
        const [conflict] = diagnostics;
        assert.equal(conflict.code, 'traefik-gateway-selector-conflict');
        assert.equal(conflict.severity, DiagnosticSeverity.Error);
        assert.match(String(conflict.message), /gatewayClass.*labelSelector.*mutually exclusive/);
        assert.equal(TextDocument.create(name, '', 1, text).getText(conflict.range), 'labelSelector');
        assert.deepEqual(validate(name, text, { validate: false }), []);
      }
    });

    it(`warns only for a non-empty legacy selector without a class in ${name}`, () => {
      const emptyClass = gatewayClass.replace('prod', '');
      const emptySelector = selector.replace('"app=web"', "''");
      for (const text of [config(selector), config(selector, emptyClass)]) {
        const diagnostics = validate(name, text);
        assert.equal(diagnostics.length, 1);
        const [warning] = diagnostics;
        assert.equal(warning.code, 'traefik-gateway-selector-deprecated');
        assert.equal(warning.severity, DiagnosticSeverity.Warning);
        assert.match(String(warning.message), /deprecated.*gatewayClass.*name/);
        assert.equal(TextDocument.create(name, '', 1, text).getText(warning.range), 'labelSelector');
      }
      assert.deepEqual(validate(name, config(gatewayClass)), []);
      assert.deepEqual(validate(name, config(emptySelector, gatewayClass)), []);
      assert.deepEqual(validate(name, config(emptySelector, emptyClass)), []);
      assert.deepEqual(validate(name, config(selector).replace('kubernetesGateway', 'kubernetesIngress')), []);
    });

    it(`preserves 2.11 catalog diagnostics in ${name}`, () => {
      assert.deepEqual(validate(name, config(selector), { version: '2.11' }), []);
      const diagnostics = validate(name, config(selector, gatewayClass), { version: '2.11' });
      assert.deepEqual(diagnostics.map((item) => item.code), ['traefik-wrong-version']);
      assert.match(String(diagnostics[0].message), /gatewayClass.*3\.8.*2\.11/);
    });
  }

  it('keeps YAML documents separate and treats null as unset', () => {
    const text = `providers:
  kubernetesGateway:
    labelSelector: app=web
    gatewayClass:
---
providers:
  kubernetesGateway:
    labelSelector: null
    gatewayClass: prod
`;
    assert.deepEqual(validate('traefik.yaml', text).map((item) => item.code), ['traefik-gateway-selector-deprecated']);
  });
});

describe('Traefik validation', () => {
  it('accepts official and representative Compose fixtures', () => {
    const fixture = (name: string): string => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
    const official = validate('official-file.yml', fixture('official-file.yml'));
    assert.deepEqual(official, []);
    const compose = validate('docker-compose.yml', fixture('compose-real-world.yml'));
    assert.deepEqual(compose.filter((diagnostic) => diagnostic.code === 'traefik-unknown-key'), []);
    assert.deepEqual(validate('non-traefik.yml', fixture('non-traefik.yml')), []);
  });

  it('accepts a real file-provider configuration', () => {
    const text = `http:
  routers:
    app:
      rule: Host(\`example.com\`)
      service: app
      middlewares:
        - secure
  services:
    app:
      loadBalancer:
        servers:
          - url: http://127.0.0.1:8080
  middlewares:
    secure:
      headers:
        stsSeconds: 31536000
`;
    const codes = validate('dynamic.yml', text).map((diagnostic) => diagnostic.code);
    assert.deepEqual(codes, []);
  });

  it('accepts valid multi-document Kubernetes YAML', () => {
    const state = analyze('route.yml', `apiVersion: traefik.io/v1alpha1
kind: Middleware
metadata:
  name: headers
spec:
  headers:
    frameDeny: true
---
apiVersion: traefik.io/v1alpha1
kind: IngressRoute
metadata:
  name: app
spec:
  routes:
    - match: Host(\`example.com\`)
      services:
        - name: app
          port: 80
`);
    assert.deepEqual(state.syntaxDiagnostics, []);
    assert.ok(state.properties.some((property) => property.path.join('.') === 'metadata.name' && property.valueText === 'app'));
  });

  it('accepts file-provider Go templates', () => {
    const state = analyze('dynamic.yml', `http:
  routers:
  {{ range $index, $value := until 2 }}
    router{{ $value }}:
      rule: Host(\`example.com\`)
      service: app
  {{ end }}
  services:
    app:
      loadBalancer:
        servers:
          - url: http://127.0.0.1:8080
`);
    assert.deepEqual(state.syntaxDiagnostics, []);
    assert.ok(state.resources.some((resource) => resource.name.startsWith('routertemplate')));
  });

  it('reports missing router fields and undefined references', () => {
    const diagnostics = validate('dynamic.yml', `http:
  routers:
    broken:
      middlewares: missing
`);
    const codes = new Set(diagnostics.map((diagnostic) => diagnostic.code));
    assert(codes.has('traefik-router-rule'));
    assert(codes.has('traefik-router-service'));
    assert(codes.has('traefik-undefined-middleware'));
  });

  it('checks v2 versus v3 rule syntax', () => {
    const diagnostics = validate('dynamic.yml', `http:
  routers:
    app:
      rule: Headers(\`X-Tenant\`, \`acme\`)
      service: app
  services:
    app:
      loadBalancer:
        servers:
          - url: http://app
`);
    assert(diagnostics.some((diagnostic) => diagnostic.code === 'traefik-rule-version'));
  });

  it('treats Docker labels case-insensitively', () => {
    const state = analyze('docker-compose.yml', `services:
  app:
    image: app
    labels:
      - TRAEFIK.HTTP.ROUTERS.App.Rule=Host(\`example.com\`)
      - Traefik.HTTP.Routers.App.Service=backend
      - traefik.http.services.backend.loadbalancer.server.port=8080
`);
    assert.equal(state.kind, 'compose');
    assert.equal(state.resources.find((resource) => resource.type === 'routers')?.name, 'App');
    const diagnostics = validateDocument(state, DEFAULT_SETTINGS, collectWorkspaceDefinitions([state]), ['/workspace']);
    assert.equal(diagnostics.filter((diagnostic) => diagnostic.code === 'traefik-unknown-key').length, 0);
  });

  it('reports version-specific static keys', () => {
    const diagnostics = validate('traefik.yml', 'core:\n  defaultRuleSyntax: v3\n', { version: '2.11' });
    assert(diagnostics.some((diagnostic) => diagnostic.code === 'traefik-wrong-version'));
  });

  it('reports conservative security and TLS issues', () => {
    const diagnostics = validate('traefik.yml', `api:
  insecure: true
entryPoints:
  web:
    address: :80
  websecure:
    address: :443
serversTransport:
  insecureSkipVerify: true
`);
    const codes = new Set(diagnostics.map((diagnostic) => diagnostic.code));
    assert(codes.has('sec-dashboard-insecure'));
    assert(codes.has('sec-http-no-redirect'));
    assert(codes.has('tls-insecure-skip-verify'));
  });

  it('parses TOML resources and provides an outline', () => {
    const state = analyze('dynamic.toml', `[http.routers.app]
rule = "Host(\`example.com\`)"
service = "app"
[http.services.app.loadBalancer]
passHostHeader = true
`);
    assert.equal(state.kind, 'dynamic');
    assert.equal(state.resources.length, 2);
    assert.equal(provideSymbols(state).length, 2);
  });
});

describe('completion edit ranges', () => {
  function complete(name: string, text: string): { label: string; range: unknown; newText: string }[] {
    const lines = text.split('\n');
    const position = { line: lines.length - 1, character: lines[lines.length - 1].length };
    const doc = TextDocument.create(`file:///workspace/${name}`, 'yaml', 1, text);
    return provideCompletions(analyzeDocument(doc), doc, position, DEFAULT_SETTINGS).map((item) => {
      assert.ok(item.textEdit && 'range' in item.textEdit, `${item.label} has no edit range`);
      return { label: item.label, range: item.textEdit.range, newText: item.textEdit.newText };
    });
  }

  it('replaces only the label segment after the last dot', () => {
    const items = complete('docker-compose.yml', 'services:\n  app:\n    labels:\n      traefik.enable: "true"\n      traefik.http.routers.app.mi');
    const middlewares = items.find((item) => item.label === 'middlewares');
    assert.ok(middlewares);
    assert.deepEqual(middlewares.range, { start: { line: 4, character: 31 }, end: { line: 4, character: 33 } });
    assert.equal(middlewares.newText, 'middlewares');
  });

  it('replaces the key being typed in file-provider YAML', () => {
    const items = complete('dynamic.yml', 'http:\n  middlewares:\n    gzip:\n      comp');
    const compress = items.find((item) => item.label.toLowerCase() === 'compress');
    assert.ok(compress);
    assert.deepEqual(compress.range, { start: { line: 3, character: 6 }, end: { line: 3, character: 10 } });
  });
});
