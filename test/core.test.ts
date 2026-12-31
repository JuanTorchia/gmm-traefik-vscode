import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import path from 'node:path';
import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { analyzeDocument, classifyDocument } from '../server/src/analyzer';
import { AnalyzedDocument, DEFAULT_SETTINGS, ServerSettings } from '../server/src/model';
import { collectWorkspaceDefinitions, provideCompletions, provideHover, provideSymbols } from '../server/src/providers';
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

  it('masks multi-line Helm template comments, split actions and braces inside strings', () => {
    const text = `{{- /* Traefik IngressRouteTCP for the gRPC port.
       Rendered when the className starts with "traefik",
       a non-TLS TCP router can only match HostSNI(\`*\`). */}}
{{- $serviceName := ternary (include "app.name" (list . "all"))
      (include "app.name" (list . "filer")) .Values.allInOne.enabled }}
{{- if .Values.enabled }}
apiVersion: traefik.io/v1alpha1
kind: IngressRouteTCP
metadata:
  name: {{ include "app.fullname" . }}-grpc
  annotations: {{- include "app.annotations" (dict "context" $) | nindent 4 }}
    example.com/owner: platform
  labels:
    app.kubernetes.io/name: {{ printf "%s}" .Chart.Name | trunc 63 }}
    {{- with include "app.labels" (dict "context" $
          "exclude" "{}") }}{{ . | nindent 4 }}{{ end }}
spec:
  entryPoints:
    - grpc
  routes:
    - {{- with .Values.priority }}
      priority: {{ . }}
      {{- end }}
      match: HostSNI(\`*\`)
      services:
        - name: {{ $serviceName }}
          port: {{ .Values.port }}
{{- end }}
`;
    const state = analyze('ingressroutetcp.yaml', text);
    assert.equal(state.kind, 'kubernetes');
    assert.deepEqual(state.syntaxDiagnostics, []);
    assert.deepEqual(validate('ingressroutetcp.yaml', text).filter((diagnostic) => diagnostic.severity === DiagnosticSeverity.Error), []);
    assert.equal(state.properties.find((property) => property.path.join('.') === 'kind')?.keyRange.start.line, 7);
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

describe('Docker Compose interpolated labels', () => {
  it('parses interpolated keys and suppresses false undefined-reference diagnostics', () => {
    const text = `services:
  whoami:
    image: traefik/whoami
    labels:
      - "traefik.http.routers.whoami.middlewares=\${COMPOSE_PROJECT_NAME}-auth"
      - "traefik.http.routers.whoami.service=\${COMPOSE_PROJECT_NAME}-svc"
      - "traefik.http.middlewares.\${COMPOSE_PROJECT_NAME}-auth.basicauth.users=\${BASIC_AUTH}"
      - "traefik.http.services.\${COMPOSE_PROJECT_NAME}-svc.loadbalancer.server.port=80"
`;
    const state = analyze('compose.yaml', text);
    assert.equal(state.kind, 'compose');
    assert.equal(state.properties.length, 4);
    const diagnostics = validateDocument(state, DEFAULT_SETTINGS, collectWorkspaceDefinitions([state]), ['/workspace']);
    assert.deepEqual(diagnostics, []);
  });

  it('captures all labels from secret-santa and jam style compose files without false positives', () => {
    const secretSanta = `services:
  frontend:
    image: app
    labels:
      - "traefik.enable=true"
      - "project-name=\${PROJECT_NAME}"
      - "traefik.http.routers.\${PROJECT_NAME}-frontend.rule=Host(\${PROJECT_DOMAINS})"
      - "traefik.http.routers.\${PROJECT_NAME}-frontend.tls=true"
      - "traefik.http.routers.\${PROJECT_NAME}-frontend-unsecure.rule=Host(\${PROJECT_DOMAINS})"
      - "traefik.http.routers.\${PROJECT_NAME}-frontend-unsecure.middlewares=redirect-to-https@file"
`;
    const santaState = analyze('docker-compose.yml', secretSanta);
    assert.equal(santaState.properties.length, 5);
    assert.deepEqual(validateDocument(santaState, DEFAULT_SETTINGS, collectWorkspaceDefinitions([santaState]), ['/workspace']), []);
    const hover = provideHover(santaState, { line: 6, character: 20 }, DEFAULT_SETTINGS);
    assert.ok(hover && typeof hover.contents === 'object' && 'value' in hover.contents);
    assert.match(hover.contents.value, /traefik\.http\.routers\.\$\{PROJECT_NAME\}-frontend\.rule/);

    const jam = `services:
  grafana:
    labels:
      - traefik.http.routers.grafana.rule=(Host(\`\${JAM_HOST}\`) && PathPrefix(\`/_/grafana\`))
      - traefik.http.routers.grafana.tls=true
      - traefik.http.routers.grafana.tls.certresolver=letsencrypt
      - traefik.enable=true
  ui:
    labels:
      - traefik.http.routers.\${COMPOSE_PROJECT_NAME}_ui.rule=Host(\`\${JAM_HOST}\`)
      - traefik.http.routers.\${COMPOSE_PROJECT_NAME}_ui.tls=true
      - traefik.http.routers.\${COMPOSE_PROJECT_NAME}_ui.tls.certresolver=letsencrypt
      - traefik.enable=true
  pantry:
    labels:
      - traefik.http.routers.\${COMPOSE_PROJECT_NAME}_pantry.rule=(Host(\`\${JAM_HOST}\`) && PathPrefix(\`/_/pantry\`))
      - traefik.http.routers.\${COMPOSE_PROJECT_NAME}_pantry.middlewares=\${COMPOSE_PROJECT_NAME}_pantry_stripprefix
      - traefik.http.middlewares.\${COMPOSE_PROJECT_NAME}_pantry_stripprefix.stripprefix.prefixes=/_/pantry
      - traefik.http.routers.\${COMPOSE_PROJECT_NAME}_pantry.tls=true
      - traefik.http.routers.\${COMPOSE_PROJECT_NAME}_pantry.tls.certresolver=letsencrypt
      - traefik.enable=true
  traefik:
    labels:
      - traefik.http.routers.http-catchall.rule=HostRegexp(\`.+\`)
      - traefik.http.routers.http-catchall.entrypoints=web
      - traefik.http.routers.http-catchall.middlewares=redirect-to-https@docker
      - traefik.http.middlewares.redirect-to-https.redirectscheme.scheme=https
      - traefik.enable=true
`;
    const jamState = analyze('docker-compose.yml', jam);
    assert.equal(jamState.properties.length, 19);
    const jamDiagnostics = validateDocument(jamState, DEFAULT_SETTINGS, collectWorkspaceDefinitions([jamState]), ['/workspace']);
    assert.deepEqual(jamDiagnostics, []);
  });

  it('supports map syntax, default values with dots/colons, wildcard segments, workspace refs, and completions', () => {
    const text = `services:
  app:
    labels:
      "traefik.http.routers.\${APP:-web.prod}.rule": "Host(\`\${DOMAIN:-example.com}\`)"
      traefik.http.routers.\${APP:-web.prod}.tls.domains[\${IDX}].main: example.com
      traefik.\${PROTO}.routers.\${APP}.rule: Host(\`example.com\`)
      traefik.http.routers.app.entrypoints: \${TRAEFIK_ENTRYPOINT}
      traefik.http.routers.app.tls.certresolver: \${CERT_RESOLVER}
      traefik.http.routers.app.service: \${DYNAMIC_SVC}
      traefik.http.routers.app.middlewares: \${DYNAMIC_MW}
`;
    const staticDoc = analyze('traefik.yml', 'entryPoints:\n  web:\n    address: ":80"\ncertificatesResolvers:\n  le:\n    acme:\n      email: ops@example.com\n');
    const composeDoc = analyze('docker-compose.yml', text);
    assert.equal(composeDoc.properties.length, 7);
    const definitions = collectWorkspaceDefinitions([staticDoc, composeDoc]);
    assert.deepEqual(validateDocument(composeDoc, DEFAULT_SETTINGS, definitions, ['/workspace']), []);

    const completionDoc = TextDocument.create(
      'file:///workspace/docker-compose.yml',
      'yaml',
      1,
      'services:\n  app:\n    labels:\n      - "traefik.http.routers.${APP:-web}.r',
    );
    const items = provideCompletions(analyzeDocument(completionDoc), completionDoc, { line: 3, character: 44 }, DEFAULT_SETTINGS);
    assert.ok(items.some((item) => item.label === 'rule'), items.map((item) => item.label).join(', '));
  });

  it('still catches typos in static segments and truly missing static references', () => {
    const text = `services:
  app:
    labels:
      - "traefik.enable=true"
      - "traefik.http.routers.valid.rule=Host(\`valid.example.com\`)"
      - "traefik.http.routers.valid.service=valid"
      - "traefik.http.services.valid.loadbalancer.server.port=80"
      - "traefik.http.routers.\${APP}.entrypoint=web"
      - "traefik.http.routers.\${APP}.tls.domains[\${IDX}].mian=example.com"
      - "traefik.http.middlewares.\${APP}-auth.basicauth.userz=admin:hash"
      - "traefik.http.routers.\${APP}.middlewares=\${APP}-auth,missing-mw"
      - "traefik.http.routers.\${APP}.service=missing-svc"
      - "traefik.http.routers.escaped.middlewares=$$not-interpolated"
`;
    const state = analyze('docker-compose.yml', text);
    assert.equal(state.properties.length, 10);
    const diagnostics = validateDocument(state, DEFAULT_SETTINGS, collectWorkspaceDefinitions([state]), ['/workspace']);
    const unknownKeys = diagnostics.filter((item) => item.code === 'traefik-unknown-key').map((item) => String(item.message));
    assert.equal(unknownKeys.length, 3, unknownKeys.join('\n'));
    assert.ok(unknownKeys.some((msg) => msg.includes('entrypoint')));
    assert.ok(unknownKeys.some((msg) => msg.includes('mian')));
    assert.ok(unknownKeys.some((msg) => msg.includes('userz')));
    const undefinedRefs = diagnostics.filter((item) => String(item.code).startsWith('traefik-undefined-')).map((item) => String(item.message));
    assert.equal(undefinedRefs.length, 3, undefinedRefs.join('\n'));
    assert.ok(undefinedRefs.some((msg) => msg.includes('missing-mw')));
    assert.ok(undefinedRefs.some((msg) => msg.includes('missing-svc')));
    assert.ok(undefinedRefs.some((msg) => msg.includes('$$not-interpolated')));
    assert.ok(!undefinedRefs.some((msg) => msg.includes('${APP}-auth')));
  });
});

describe('Docker Swarm stack files', () => {
  const stackWithTypo = `services:
  web:
    image: traefik/whoami
    deploy:
      replicas: 2
      labels:
        - "traefik.enable=true"
        - "traefik.swarm.network=proxy"
        - "traefik.http.routers.web.rule=Host(\`example.com\`)"
        - "traefik.http.routers.web.entrypoint=websecure"
        - "traefik.http.routers.web.service=web"
        - "traefik.http.services.web.loadbalancer.server.port=80"
`;

  it('validates deploy.labels in Swarm stack files just like docker-compose.yml', () => {
    const composeBaseline = validate('docker-compose.yml', stackWithTypo).map((d) => d.code);
    assert.deepEqual(composeBaseline, ['traefik-unknown-key']);

    for (const name of [
      'docker-stack.yml',
      'docker-stack.yaml',
      'docker-stack.prod.yml',
      'stack.yml',
      'stack.yaml',
      'stack-prod.yaml',
      'app.stack.yml',
      'app.stack.yaml',
      'app.docker-stack.yml',
      'app.docker-stack.yaml',
    ]) {
      assert.equal(classifyDocument(`/workspace/${name}`, stackWithTypo), 'compose', name);
      const diagnostics = validate(name, stackWithTypo);
      assert.deepEqual(diagnostics.map((d) => d.code), ['traefik-unknown-key'], name);
    }
  });

  it('accepts valid Swarm deploy.labels in map and list syntax and provides hover and completion', () => {
    const validStack = `services:
  web:
    image: traefik/whoami
    deploy:
      labels:
        traefik.enable: "true"
        traefik.swarm.network: proxy
        traefik.swarm.lbswarm: "true"
        traefik.http.routers.web.rule: Host(\`example.com\`)
        traefik.http.routers.web.entrypoints: websecure
        traefik.http.routers.web.service: web
        traefik.http.services.web.loadbalancer.server.port: "80"
`;
    const state = analyze('docker-stack.yml', validStack);
    assert.equal(state.kind, 'compose');
    assert.equal(state.properties.length, 7);
    assert.deepEqual(validateDocument(state, DEFAULT_SETTINGS, collectWorkspaceDefinitions([state]), ['/workspace']), []);
    const hover = provideHover(state, { line: 6, character: 16 }, DEFAULT_SETTINGS);
    assert.ok(hover && typeof hover.contents === 'object' && 'value' in hover.contents);
    assert.match(hover.contents.value, /traefik\.swarm\.network/);

    const doc = TextDocument.create(
      'file:///workspace/stack.yml',
      'yaml',
      1,
      'services:\n  web:\n    deploy:\n      labels:\n        - "traefik.swarm.net',
    );
    const items = provideCompletions(analyzeDocument(doc), doc, { line: 4, character: 28 }, DEFAULT_SETTINGS);
    assert.ok(items.some((item) => item.label === 'network'), items.map((item) => item.label).join(', '));
  });

  it('validates a traefik.yml that is really a Compose or Swarm stack as Compose', () => {
    const stack = `version: '3.3'
services:
  traefik:
    image: traefik:v2.11
    ports:
      - 80:80
    deploy:
      placement:
        constraints:
          - node.labels.traefik-public.certificates == true
      labels:
        - traefik.enable=true
        - traefik.http.routers.traefik-public-http.rule=Host(\`traefik.example.com\`)
        - traefik.http.routers.traefik-public-http.entrypoint=http
        - traefik.http.routers.traefik-public-http.service=api@internal
    command:
      - --providers.swarm.endpoint=unix:///var/run/docker.sock
networks:
  traefik-public:
    external: true
`;
    assert.equal(classifyDocument('/workspace/traefik.yml', stack), 'compose');
    assert.deepEqual(validate('traefik.yml', stack).map((d) => `${d.range.start.line}:${d.code}`), ['13:traefik-unknown-key', '16:traefik-wrong-version', '12:sec-dashboard-no-auth']);
    assert.equal(classifyDocument('/workspace/traefik.yaml', 'services:\n  web:\n    image: nginx\n'), 'none');
    assert.equal(classifyDocument('/workspace/traefik.yml', 'entryPoints:\n  web:\n    address: ":80"\nproviders:\n  docker: {}\n'), 'static');
  });

  it('does not capture non-Compose YAML or stack files without Traefik labels', () => {
    assert.equal(classifyDocument('/workspace/docker-stack.yml', 'services:\n  web:\n    image: nginx\n    deploy:\n      labels:\n        com.example.role: web\n'), 'none');
    assert.equal(classifyDocument('/workspace/stack.yml', 'services:\n  web:\n    image: nginx\n'), 'none');
    assert.equal(classifyDocument('/workspace/stack.yaml', 'resolver: lts-22.0\npackages:\n  - .\n'), 'none');
    assert.equal(
      classifyDocument('/workspace/stack.yml', "AWSTemplateFormatVersion: '2010-09-09'\nDescription: Routes via traefik.example.com\nResources:\n  Bucket:\n    Type: AWS::S3::Bucket\n"),
      'none',
    );
    assert.equal(classifyDocument('/workspace/stack.yml', 'domains:\n  - traefik.example.com\n'), 'none');
    assert.equal(
      classifyDocument('/workspace/stack.yml', 'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  labels:\n    traefik.example/role: proxy\n'),
      'none',
    );
    assert.equal(
      classifyDocument('/workspace/stack.yml', 'apiVersion: traefik.io/v1alpha1\nkind: IngressRoute\nmetadata:\n  name: app\n'),
      'kubernetes',
    );
    assert.equal(classifyDocument('/workspace/stackdriver.yml', 'services:\n  web:\n    labels:\n      - traefik.enable=true\n'), 'none');
    assert.equal(classifyDocument('/workspace/haystack.yml', 'services:\n  web:\n    labels:\n      - traefik.enable=true\n'), 'none');
  });
});

describe('static catalog lists of objects', () => {
  it('accepts the gateways of the Kubernetes Gateway provider', () => {
    assert.deepEqual(validate('traefik.yml', 'providers:\n  kubernetesGateway:\n    gateways:\n      - name: main\n        namespace: infra\n'), []);
  });
});

describe('static and dynamic configuration in one file', () => {
  const mixed = (...file: string[]): string => ['entryPoints:', '  web:', '    address: ":80"', 'providers:', '  file:', ...file.map((line) => `    ${line}`),
    'http:', '  routers:', '    web:', '      rule: Host(`a.example.com`)', '      service: app', '  services:', '    app:', '      loadBalancer:', '        servers:',
    '          - url: http://app:80', 'tls:', '  options:', '    default:', '      minVersion: VersionTLS12', ''].join('\n');
  const unknown = (name: string, text: string): string[] => validate(name, text).filter(({ code }) => code === 'traefik-unknown-key').map(({ message }) => /“(.*)”/.exec(String(message))![1]);
  const self = mixed('filename: /etc/traefik/traefik.yml');

  it('accepts dynamic sections when the file provider reads the same file', () => {
    assert.deepEqual(validate('traefik.yml', self), []);
    assert.deepEqual(validate('traefik.yml', self, { version: '2.11' }), []);
    assert.deepEqual(validate('traefik.yml', mixed('filename: ./traefik.yml', 'watch: true')), []);
    assert.deepEqual(validate('traefik.toml', `[entryPoints.web]
address = ":80"
[providers.file]
filename = "/etc/traefik/traefik.toml"
[http.routers.web]
rule = "Host(\`a.example.com\`)"
service = "app"
[[http.services.app.loadBalancer.servers]]
url = "http://app:80"
`), []);
  });

  it('accepts variants of the deployed file and other file names', () => {
    for (const name of ['prod.traefik.yml', 'compose-traefik.yml']) assert.deepEqual(validate(name, self), [], name);
    assert.deepEqual(validate('proxy.yml', mixed('filename: /etc/traefik/proxy.yml')), []);
  });

  it('keeps reporting dynamic sections that Traefik ignores', () => {
    for (const file of [['watch: true'], ['filename: /etc/traefik/dynamic.yml'], ['filename: /etc/traefik/traefik.yml', 'directory: /etc/traefik/dynamic']]) {
      const keys = unknown('traefik.yml', mixed(...file));
      assert.ok(keys.includes('http.routers.web.rule') && keys.includes('tls.options'), file.join());
    }
  });

  it('validates each section with its own options', () => {
    const text = self.replace('address:', 'adress:').replace('service: app', 'servce: app').replace('minVersion', 'minVersoin');
    assert.deepEqual(unknown('traefik.yml', text), ['entryPoints.web.adress', 'http.routers.web.servce', 'tls.options.default.minVersoin']);
    assert.ok(validate('traefik.yml', text).some(({ code }) => code === 'traefik-router-service'));
    assert.deepEqual(unknown('traefik.yml', `${self}routers: {}\n`), ['routers']);
  });

  it('completes and describes the options of both kinds', () => {
    const complete = (text: string, line: number, character: number): string[] => {
      const document = TextDocument.create('file:///workspace/traefik.yml', 'yaml', 1, text);
      return provideCompletions(analyzeDocument(document), document, { line, character }, DEFAULT_SETTINGS).map(({ label }) => label);
    };
    const root = complete(self, self.split('\n').length - 1, 0);
    assert.ok(['entryPoints', 'providers', 'http', 'tls'].every((key) => root.includes(key)));
    assert.ok(!root.includes('rule'));
    assert.equal(new Set(root).size, root.length);
    assert.ok(complete(self, 9, 6).includes('middlewares'));
    assert.ok(complete(self, 2, 4).includes('address'));
    const hover = (line: number): string => JSON.stringify(provideHover(analyze('traefik.yml', self), { line, character: 7 }, DEFAULT_SETTINGS));
    assert.match(hover(9), /http\.routers\.web\.rule/);
    assert.match(hover(2), /entryPoints\.web\.address/);
  });
});

describe('Traefik flags in the command of a Compose service', () => {
  const service = (image: string, ...lines: string[]): string => ['services:', '  proxy:', `    image: ${image}`, ...lines.map((line) => `    ${line}`), ''].join('\n');
  const list = (image: string, ...flags: string[]): string => service(image, 'command:', ...flags.map((flag) => `  - ${flag}`));
  const flagged = (text: string, overrides: Partial<ServerSettings> = {}): string[] => {
    const lines = text.split('\n');
    return validate('docker-compose.yml', text, { securityLint: false, ...overrides }).map(({ range, code }) =>
      `${code} ${lines[range.start.line].slice(range.start.character, range.end.character)}`);
  };

  it('reports unknown flags in a file without Traefik labels', () => {
    const text = list('traefik:v3.8',
      '--entrypoints.websecure.address=:443',
      '--certificatesresolvers.le.acme.tlschalenge=true',
      '"--providers.docker.exposedByDefaul=false"',
      '--entryPoints.web.http.redirections.entryPoint.too=websecure');
    assert.equal(classifyDocument('/workspace/docker-compose.yml', text), 'compose');
    assert.deepEqual(flagged(text), [
      'traefik-unknown-key --certificatesresolvers.le.acme.tlschalenge',
      'traefik-unknown-key --providers.docker.exposedByDefaul',
      'traefik-unknown-key --entryPoints.web.http.redirections.entryPoint.too',
    ]);
    assert.equal(validate('docker-compose.yml', text)[0].message, 'Unknown Traefik flag “--certificatesresolvers.le.acme.tlschalenge”.');
    assert.deepEqual(flagged(text, { validate: false }), []);
  });

  it('accepts every spelling that Traefik accepts', () => {
    assert.deepEqual(flagged(list('traefik:v3.8',
      '--API.InSecure=true', '-api.dashboard', '--entrypoints.web', '--entrypoints.web.address', '":80"',
      '--log.maxage', '"-1"',
      '--entryPoints.web.http.tls.domains[0].main=example.com', '--entryPoints.web.http.tls.domains[0].sans[0]=a.example.com',
      '--entryPoints.web.forwardedHeaders.trustedIPs[0]=10.0.0.1', '--metrics.prometheus.buckets=0.1,0.3',
      '--tracing.resourceAttributes.service.name=proxy', '--accesslog.fields.headers.names.User-Agent=keep',
      '--providers.plugin.custom.any.setting=1', '--experimental.plugins.demo.settings.envs=A',
      '--providers.kubernetesGateway.gateways[0].name=main',
      '--certificatesresolvers.${RESOLVER:-le.x}.acme.email=$EMAIL', '--${PREFIX}.email=a@example.com')), []);
  });

  it('picks the catalog from the image tag instead of the version setting', () => {
    const swarm = '--providers.docker.swarmMode=true';
    for (const image of ['traefik', 'traefik:latest', 'docker.io/library/traefik:v3.1', 'traefik:3.8.3@sha256:0123']) {
      assert.deepEqual(flagged(list(image, swarm), { version: '2.11' }), ['traefik-wrong-version --providers.docker.swarmMode'], image);
    }
    assert.equal(validate('docker-compose.yml', list('traefik:v3.8', swarm))[0].message,
      'Flag “--providers.docker.swarmMode” belongs to Traefik 2.11, but the service image runs Traefik v3.');
    for (const image of ['traefik:v2.11', 'traefik:2', 'traefik:${VERSION}', 'traefik:${VERSION:-v3.8}', '${IMAGE:-traefik:${VERSION:-3.8}}', 'traefik@sha256:0123']) {
      assert.deepEqual(flagged(list(image, swarm, '--api.insecur=true')), ['traefik-unknown-key --api.insecur'], image);
    }
    assert.deepEqual(flagged(list('traefik:v2.11', '--providers.swarm=true')), ['traefik-wrong-version --providers.swarm']);
    assert.deepEqual(flagged(list('traefik:v2.8', '--hub.tls.insecure=true', '--providers.redis.token=x')), []);
  });

  it('ignores services that do not run a supported Traefik with these arguments', () => {
    for (const image of ['traefik/whoami', 'nginx', 'traefik:1.7', 'traefik:v3.0.0-beta3', 'traefik:picodon', 'example/traefik-hub:v3']) {
      assert.deepEqual(flagged(list(image, '--foo.bar=1')), [], image);
    }
    assert.deepEqual(flagged(service('traefik:v3.8', 'entrypoint: ["sh", "-c"]', 'command: ["--foo.bar=1"]')), []);
    assert.deepEqual(flagged(service('traefik:v3.8', 'command: sh -c "traefik --foo.bar=1"')), []);
    assert.deepEqual(flagged(service('traefik:v3.8', 'entrypoint: traefik', 'command: ["--foo.bar=1"]')), ['traefik-unknown-key --foo.bar']);
  });

  it('stops where Traefik stops reading flags', () => {
    assert.deepEqual(flagged(list('traefik:v3.8', '--api=true', 'x', '--foo=1')), []);
    assert.deepEqual(flagged(list('traefik:v3.8', '--api', '--', '--foo=1')), []);
    assert.deepEqual(flagged(list('traefik:v3.8', '--configFile=/traefik.yml', '--foo=1')), []);
    assert.deepEqual(flagged(list('traefik:v3.8', '# --foo=1', '--api')), []);
    assert.deepEqual(flagged(list('traefik:v3.8', 'traefik', '--foo=1')), ['traefik-unknown-key --foo']);
  });

  it('reads string, block and inline commands', () => {
    assert.deepEqual(flagged(service('traefik:v3.8', 'command: --api.insecure=true --providers.dockr=true')), ['traefik-unknown-key --providers.dockr']);
    for (const style of ['>', '>-', '|']) {
      assert.deepEqual(flagged(service('traefik:v3.8', `command: ${style}`, '  --api.insecure=true', '  --providers.docker.constraints="Label(`a b`, `c`)"', '  --log.leve=DEBUG')),
        ['traefik-unknown-key --log.leve'], style);
    }
    assert.deepEqual(flagged(service('traefik:v3.8', 'command: |', '  --api.insecure=true \\', '  --log.leve=DEBUG')), ['traefik-unknown-key --log.leve']);
    assert.deepEqual(flagged(service('traefik:v3.8', 'command: ["--api", "--pingg"]')), ['traefik-unknown-key --pingg']);
  });

  it('follows anchors and merge keys, and skips names rendered by templates', () => {
    const merged = 'x-proxy: &proxy\n  image: traefik:v3.8\n  command: [--foo=1]\nservices:\n  a:\n    <<: *proxy\n';
    assert.deepEqual(flagged(merged), ['traefik-unknown-key *proxy']);
    assert.deepEqual(flagged(list('traefik:v3.8', '--entrypoints.{{ name }}.address=:80', '--{{ option }}=1', '--foo=1')), ['traefik-unknown-key --foo']);
  });
});
