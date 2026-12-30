import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { parse } from 'yaml';
import { analyzeDocument } from '../server/src/analyzer';
import { DEFAULT_SETTINGS, ServerSettings } from '../server/src/model';
import { collectWorkspaceDefinitions, provideCodeActions, provideHover } from '../server/src/providers';
import { validateDocument } from '../server/src/validator';

type Version = ServerSettings['version'];

function open(text: string, name = 'route.yml'): { document: TextDocument; state: ReturnType<typeof analyzeDocument> } {
  const document = TextDocument.create(`file:///workspace/${name}`, 'yaml', 1, text);
  return { document, state: analyzeDocument(document) };
}

function findings(text: string, version: Version = '3.8', others: string[] = []): string[] {
  const { document, state } = open(text);
  const definitions = collectWorkspaceDefinitions([state, ...others.map((other) => open(other, 'traefik.yml').state)]);
  return validateDocument(state, { ...DEFAULT_SETTINGS, version }, definitions, ['/workspace'])
    .filter(({ code }) => code === 'traefik-unknown-key' || String(code).startsWith('traefik-rule-'))
    .map(({ code, message, range }) => (code === 'traefik-unknown-key' ? String(message) : `${code} ${document.getText(range)}`));
}

const resource = (kind: string, spec: string, apiVersion = 'traefik.io/v1alpha1'): string => `apiVersion: ${apiVersion}\nkind: ${kind}\nmetadata:\n  name: app\nspec:\n${spec}`;
const route = (match: string, kind = 'IngressRoute', extra = ''): string => resource(kind, `  routes:\n    - match: ${match}\n${extra}      services:\n        - name: app\n          port: 80\n`);

describe('IngressRoute rules', () => {
  // Traefik 3.8.3 gives these rules the same verdict in a CRD as in the file provider.
  const verdicts = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'rules', 'verdicts.json'), 'utf8')) as Array<{ protocol: string; rule: string; v2: boolean; v3: boolean }>;

  it('accepts and rejects the same rules as Traefik', () => {
    for (const { protocol, rule, v2, v3 } of verdicts) {
      const text = route(JSON.stringify(rule), protocol === 'tcp' ? 'IngressRouteTCP' : 'IngressRoute');
      assert.equal(findings(text).length === 0, v3, `v3 ${rule}`);
      assert.equal(findings(text, '2.11').length === 0, v2, `v2 ${rule}`);
    }
  });

  it('checks every route of every document', () => {
    const text = [
      resource('IngressRoute', '  routes:\n    - match: Host(`a.com`)\n    - match: Host(`a.com`) && PathPrefx(`/api`)\n'),
      route('HostSNI(`a.com`)'),
      route('Host(`a.com`)', 'IngressRouteTCP'),
      route('HostSNI(`*`)', 'IngressRouteTCP'),
    ].join('---\n');
    assert.deepEqual(findings(text), [
      'traefik-rule-matcher Host(`a.com`) && PathPrefx(`/api`)',
      'traefik-rule-matcher HostSNI(`a.com`)',
      'traefik-rule-matcher Host(`a.com`)',
    ]);
  });

  it('reads the syntax of the route and the default of the workspace', () => {
    const rule = 'Host(`a.com`, `b.com`)';
    assert.deepEqual(findings(route(rule)), [`traefik-rule-version ${rule}`]);
    assert.deepEqual(findings(route(rule, 'IngressRoute', '      syntax: v2\n')), []);
    assert.deepEqual(findings([route(rule, 'IngressRoute', '      syntax: v2\n'), route(rule)].join('---\n')), [`traefik-rule-version ${rule}`]);
    assert.deepEqual(findings(route(rule), '3.8', ['core:\n  defaultRuleSyntax: v2\n']), []);
  });

  it('accepts rules that Helm renders', () => {
    for (const match of ['Host(`{{ .Values.host }}`)', '{{ .Values.match }}', '{{ include "app.match" . | quote }}', '"Host(`{{ .Values.host }}`){{ if .Values.path }} && PathPrefix(`{{ .Values.path }}`){{ end }}"', 'Host(`${DOMAIN}`)']) {
      assert.deepEqual(findings(route(match)), [], match);
    }
    assert.deepEqual(findings(route('Hots(`{{ .Values.host }}`)')), ['traefik-rule-matcher Hots(`{{ .Values.host }}`)']);
  });

  it('replaces single quotes with backticks', () => {
    const { document, state } = open(route("Host('a.com')"));
    const property = state.properties.find(({ path: keys }) => keys.at(-1) === 'match')!;
    const [action] = provideCodeActions(state, document, property.valueRange, []);
    assert.equal(TextDocument.applyEdits(document, action.edit!.changes![document.uri]), route('Host(`a.com`)'));
  });
});

describe('IngressRoute fields', () => {
  it('reports the fields that Kubernetes rejects, once each', () => {
    const text = resource('IngressRoute', '  entrypoints: [web]\n  routes:\n    - match: Host(`a.com`)\n      kind: Rule\n      middleware:\n        - name: auth\n      services:\n        - name: app\n          Port: 80\n  tls:\n    certresolver: le\n');
    assert.deepEqual(findings(text), [
      'Unknown IngressRoute field “spec.entrypoints”. Use “entryPoints”.',
      'Unknown IngressRoute field “spec.routes.0.middleware”.',
      'Unknown IngressRoute field “spec.routes.0.services.0.Port”. Use “port”.',
      'Unknown IngressRoute field “spec.tls.certresolver”. Use “certResolver”.',
    ]);
  });

  it('knows which fields each kind has', () => {
    assert.deepEqual(findings(route('HostSNI(`a.com`)', 'IngressRouteTCP', '      kind: Rule\n')), ['Unknown IngressRouteTCP field “spec.routes.0.kind”.']);
    assert.deepEqual(findings(resource('IngressRouteUDP', '  routes:\n    - match: HostSNI(`a.com`)\n')), ['Unknown IngressRouteUDP field “spec.routes.0.match”.']);
  });

  it('accepts every field of the official CRD schemas, and only in their spelling', () => {
    const directory = path.join(__dirname, 'fixtures/corpus/traefik-upstream/docs/content/reference/dynamic-configuration');
    interface Schema { properties?: Record<string, Schema>; items?: Schema; additionalProperties?: unknown }
    const sample = (schema: Schema, rename: (key: string) => string): unknown => {
      if (schema.properties) return Object.fromEntries(Object.entries(schema.properties).map(([key, child]) => [rename(key), sample(child, rename)]));
      if (schema.items) return [sample(schema.items, rename)];
      return schema.additionalProperties ? { 'X-Custom-Header': 'a' } : '';
    };
    for (const kind of ['IngressRoute', 'IngressRouteTCP', 'IngressRouteUDP']) {
      const definition = parse(fs.readFileSync(path.join(directory, `traefik.io_${kind.toLowerCase()}s.yaml`), 'utf8'));
      const { spec } = definition.spec.versions[0].schema.openAPIV3Schema.properties;
      const text = (rename: (key: string) => string): string => `apiVersion: traefik.io/v1alpha1\nkind: ${kind}\nspec: ${JSON.stringify(sample(spec, rename))}\n`;
      assert.deepEqual(findings(text((key) => key)), [], kind);
      const official = JSON.stringify(sample(spec, (key) => key)).match(/"[a-z]+[A-Z]\w*":/g)!;
      assert.equal(findings(text((key) => key.toLowerCase())).length, official.length, kind);
    }
  });

  it('shows the official description on hover', () => {
    const { state } = open(route('Host(`a.com`)'));
    const match = state.properties.find(({ path: keys }) => keys.at(-1) === 'match')!;
    assert.match(JSON.stringify(provideHover(state, match.keyRange.start, DEFAULT_SETTINGS)), /router's rule/);
  });

  it('ignores resources of other API groups in the same file', () => {
    const text = [route('Host(`a.com`)'), resource('IngressRoute', '  virtualhost:\n    fqdn: a.com\n  routes:\n    - match: /\n', 'contour.heptio.com/v1beta1')].join('---\n');
    assert.deepEqual(findings(text), []);
  });

  it('accepts template blocks between the fields', () => {
    const text = resource('IngressRoute', '  entryPoints:\n    {{- toYaml .Values.entryPoints | nindent 4 }}\n  routes:\n    {{- range .Values.hosts }}\n    - match: Host(`{{ . }}`)\n      kind: Rule\n      services:\n        - name: {{ $.Release.Name }}\n          port: {{ $.Values.port }}\n    {{- end }}\n  {{- with .Values.tls }}\n  tls:\n    {{- toYaml . | nindent 4 }}\n  {{- end }}\n');
    assert.deepEqual(findings(text), []);
  });
});
