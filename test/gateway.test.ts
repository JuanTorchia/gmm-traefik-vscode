import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { GatewayDocument, provideGatewayHover, scanGatewayDocument, validateGatewayDocument } from '../server/src/gateway';

function scan(text: string, name = 'gateway.yaml'): { document: TextDocument; state: GatewayDocument } {
  const document = TextDocument.create(`file:///workspace/${name}`, 'yaml', 1, text);
  return { document, state: scanGatewayDocument(document) };
}

describe('Gateway API support', () => {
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
});
