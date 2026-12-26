import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { GatewayDocument, isGatewayYaml, provideGatewayCompletions, provideGatewayHover, scanGatewayDocument, validateGatewayDocument } from '../server/src/gateway';

function scan(text: string, name = 'gateway.yaml'): { document: TextDocument; state: GatewayDocument } {
  const document = TextDocument.create(`file:///workspace/${name}`, 'yaml', 1, text);
  return { document, state: scanGatewayDocument(document) };
}

describe('Gateway API support', () => {
  const gatewayWithTls = (apiSuffix: string, kindSuffix: string, quote = ''): string => `apiVersion: ${quote}gateway.networking.k8s.io/v1${quote}${apiSuffix}
kind: ${quote}Gateway${quote}${kindSuffix}
metadata:
  name: edge
spec:
  gatewayClassName: example
  listeners:
    - name: https
      protocol: HTTPS
      port: 443
`;

  it('recognizes inline comments on either Gateway discriminator and preserves TLS diagnostics', () => {
    const variants = [
      ['without comments', '', ''],
      ['kind comment', '', ' # entry'],
      ['apiVersion comment', ' # version', ''],
      ['both comments', ' # version', ' # entry'],
    ] as const;

    for (const [name, apiSuffix, kindSuffix] of variants) {
      const text = gatewayWithTls(apiSuffix, kindSuffix);
      assert.equal(isGatewayYaml(text), true, name);
      const state = scan(text, `${name.replaceAll(' ', '-')}.yaml`).state;
      assert.deepEqual(validateGatewayDocument(state, [state]).map((item) => String(item.code)), ['gateway-tls-certificate-required'], name);
    }
  });

  it('accepts quoted discriminators and valid YAML document separators', () => {
    for (const quote of ['"', "'"]) {
      const text = `--- # document start\n${gatewayWithTls(' # version', ' # entry', quote)}... # document end\n`;
      assert.equal(isGatewayYaml(text), true, `${quote}quoted values`);
      assert.equal(scan(text).state.resources.length, 1, `${quote}quoted values`);
    }
  });

  it('does not claim comments, foreign groups, hash-bearing values, or split documents', () => {
    const controls = {
      'commented keys': '# apiVersion: gateway.networking.k8s.io/v1\n# kind: Gateway\n',
      'foreign group': 'apiVersion: gateway.example.io/v1\nkind: Gateway\n',
      'hash inside quoted apiVersion': 'apiVersion: "gateway.networking.k8s.io/v1#preview"\nkind: Gateway\n',
      'hash inside quoted kind': 'apiVersion: gateway.networking.k8s.io/v1\nkind: "Gateway#preview"\n',
      'unseparated hash is scalar content': 'apiVersion: gateway.networking.k8s.io/v1\nkind: Gateway#entry\n',
      'discriminators in separate documents': 'apiVersion: gateway.networking.k8s.io/v1\n---\nkind: Gateway\n',
    };
    for (const [name, text] of Object.entries(controls)) assert.equal(isGatewayYaml(text), false, name);
  });

  it('provides Gateway schema completion when discriminators have comments', () => {
    const text = `${gatewayWithTls(' # version', ' # entry')}  `;
    const { document, state } = scan(text);
    const completions = provideGatewayCompletions(state, document, document.positionAt(text.length));
    assert.ok(completions.some((item) => item.label === 'addresses'));
  });

  it('detects v1 and v1beta1 resources and provides official-schema hover', () => {
    const { document, state } = scan(`apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata: { name: edge }
spec:
  gatewayClassName: example
  listeners:
    - name: web
      protocol: HTTP
      port: 80
---
apiVersion: gateway.networking.k8s.io/v1beta1
kind: ReferenceGrant
metadata: { name: allow }
`);
    assert.deepEqual(state.resources.map((resource) => resource.kind), ['Gateway', 'ReferenceGrant']);
    const hover = provideGatewayHover(state, document, { line: 4, character: 5 });
    assert.match(JSON.stringify(hover?.contents), /Gateway API v1\.7\.0 schema/);
  });

  it('reports the requested semantic failures', () => {
    const gateway = scan(`apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata: { name: edge, namespace: app }
spec:
  gatewayClassName: example
  listeners:
    - name: secure
      hostname: app.example.com
      protocol: HTTPS
      port: 443
`, 'gateway.yaml').state;
    const route = scan(`apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata: { name: broken, namespace: app }
spec:
  parentRefs:
    - name: missing
    - name: edge
      sectionName: absent
  hostnames: [bad.example.com]
  rules:
    - matches: [{ path: { type: PathPrefix, value: / } }]
      filters:
        - type: RequestRedirect
        - type: URLRewrite
      backendRefs:
        - name: api
          namespace: other
          port: 9000
    - matches: [{ path: { type: PathPrefix, value: / } }]
`, 'route.yaml').state;
    const codes = [...validateGatewayDocument(gateway, [gateway, route]), ...validateGatewayDocument(route, [gateway, route])].map((item) => String(item.code));
    for (const code of ['gateway-tls-certificate-required', 'gateway-parent-not-found', 'gateway-section-not-found', 'gateway-backend-not-found', 'gateway-reference-grant-required', 'gateway-filter-config-missing', 'gateway-filter-conflict', 'gateway-duplicate-route-match']) {
      assert.ok(codes.includes(code), `missing diagnostic ${code}`);
    }
  });

  it('parses Helm scalar templates without false missing-reference diagnostics', () => {
    const state = scan(`apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata:
  name: {{ .Values.name }}
spec:
  parentRefs:
    - name: {{ .Values.gateway }}
`, 'route.yaml').state;
    assert.equal(state.resources.length, 1);
    assert.deepEqual(validateGatewayDocument(state, [state]), []);
  });

  it('matches wildcard hostnames across several labels, as Gateway API v1.7.1 defines', () => {
    // https://github.com/kubernetes-sigs/gateway-api/blob/v1.7.1/apis/v1/httproute_types.go#L77-L95
    const cases: readonly (readonly [listener: string, route: string, covered: boolean])[] = [
      ['*.example.com', '*.example.com', true],
      ['*.example.com', 'test.example.com', true],
      ['*.example.com', 'foo.test.example.com', true],
      ['*.example.com', 'example.com', false],
      ['*.example.com', 'test.example.net', false],
      ['*.example.com', 'badexample.com', false],
      ['test.example.com', '*.example.com', true],
      ['foo.test.example.com', '*.example.com', true],
      ['example.com', '*.example.com', false],
      ['*.example.com', '*.test.example.com', true],
      ['*.test.example.com', '*.example.com', true],
      ['*.example.com', '*.example.net', false],
    ];
    for (const [listener, hostname, covered] of cases) {
      const state = scan(`apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata: { name: edge }
spec:
  gatewayClassName: example
  listeners:
    - { name: web, hostname: "${listener}", protocol: HTTP, port: 80 }
---
apiVersion: gateway.networking.k8s.io/v1
kind: HTTPRoute
metadata: { name: app }
spec:
  parentRefs: [{ name: edge }]
  hostnames: ["${hostname}"]
`).state;
      const codes = validateGatewayDocument(state, [state]).map((item) => String(item.code));
      assert.deepEqual(codes, covered ? [] : ['gateway-hostname-not-covered'], `${listener} and ${hostname}`);
    }
  });

  it('requires certificates and warns about options alone on listeners that terminate TLS', () => {
    // https://github.com/kubernetes-sigs/gateway-api/blob/v1.7.1/apis/v1/gateway_types.go#L672
    const warning = ['2 gateway-tls-options-only'];
    const error = ['1 gateway-tls-certificate-required'];
    const cases: readonly (readonly [protocol: string, tls: string, expected: readonly string[]])[] = [
      ['HTTPS', '{ options: { example.com/certificate: edge } }', warning],
      ['HTTPS', '{ mode: Terminate, options: { example.com/certificate: edge } }', warning],
      ['TLS', '{ mode: Terminate, options: { example.com/certificate: edge } }', warning],
      ['HTTPS', '{ certificateRefs: [{ name: edge }] }', []],
      ['HTTPS', '{ certificateRefs: [{ name: edge }], options: { example.com/certificate: edge } }', []],
      ['TLS', '{ mode: Passthrough }', []],
      ['TLS', '{ mode: Passthrough, options: { example.com/certificate: edge } }', []],
      ['HTTPS', '{ options: {} }', error],
      ['HTTPS', '{ certificateRefs: [], options: {} }', error],
      ['TLS', '{ mode: Terminate }', error],
    ];
    for (const [protocol, tls, expected] of cases) {
      const state = scan(`apiVersion: gateway.networking.k8s.io/v1
kind: Gateway
metadata: { name: edge }
spec:
  gatewayClassName: example
  listeners:
    - name: secure
      protocol: ${protocol}
      port: 443
      tls: ${tls}
`).state;
      const codes = validateGatewayDocument(state, [state]).map((item) => `${item.severity} ${item.code}`);
      assert.deepEqual(codes, expected, `${protocol} ${tls}`);
    }
  });
});
