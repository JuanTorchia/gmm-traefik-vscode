import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { Diagnostic, DiagnosticSeverity, Position } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { analyzeDocument, classifyDocument } from '../server/src/analyzer';
import { DEFAULT_SETTINGS, ServerSettings } from '../server/src/model';
import { collectWorkspaceDefinitions, provideCompletions, provideHover } from '../server/src/providers';
import { validateDocument } from '../server/src/validator';

function open(name: string, text: string): TextDocument {
  return TextDocument.create(`file:///workspace/${name}`, name.endsWith('.toml') ? 'toml' : 'yaml', 1, text);
}

function validate(name: string, text: string, overrides: Partial<ServerSettings> = {}): Diagnostic[] {
  const state = analyzeDocument(open(name, text));
  return validateDocument(state, { ...DEFAULT_SETTINGS, ...overrides }, collectWorkspaceDefinitions([state]), ['/workspace']);
}

function completeAt(name: string, text: string, overrides: Partial<ServerSettings> = {}): string[] {
  const lines = text.split('\n');
  const position = Position.create(lines.length - 1, lines.at(-1)!.length);
  const document = open(name, text);
  return provideCompletions(analyzeDocument(document), document, position, { ...DEFAULT_SETTINGS, ...overrides }).map((item) => item.label);
}

function hoverAt(name: string, text: string, needle: string): string | undefined {
  const document = open(name, text);
  const offset = text.indexOf(needle);
  assert.ok(offset >= 0, `needle not found: ${needle}`);
  const hover = provideHover(analyzeDocument(document), document.positionAt(offset + 1), DEFAULT_SETTINGS);
  return hover && typeof hover.contents === 'object' && 'value' in hover.contents ? hover.contents.value : undefined;
}

describe('Traefik 3.8 serversTransports catalog', () => {
  it('detects typos in HTTP and TCP serversTransports in YAML and TOML', () => {
    const httpYaml = `http:
  routers:
    app:
      rule: Host(\`example.com\`)
      service: app
  services:
    app:
      loadBalancer:
        serversTransport: mtls
        servers:
          - url: https://127.0.0.1:8443
  serversTransports:
    mtls:
      serverNam: backend.internal
      peerCertSANz: []
      peerCertSANs:
        - tyep: DNSName
          value: backend.internal
      forwardingTimeouts:
        dialTimeot: 10s
`;
    const httpCodes = validate('dynamic.yml', httpYaml).filter((d) => d.code === 'traefik-unknown-key').map((d) => String(d.message));
    assert.equal(httpCodes.length, 4, httpCodes.join('\n'));
    assert.ok(httpCodes.some((m) => m.includes('serverNam')));
    assert.ok(httpCodes.some((m) => m.includes('peerCertSANz')));
    assert.ok(httpCodes.some((m) => m.includes('tyep')));
    assert.ok(httpCodes.some((m) => m.includes('dialTimeot')));

    const tcpYaml = `tcp:
  routers:
    db:
      rule: HostSNI(\`db.example.com\`)
      service: db
  services:
    db:
      loadBalancer:
        serversTransport: db-mtls
        servers:
          - address: 127.0.0.1:5432
  serversTransports:
    db-mtls:
      dialTimeot: 10s
      tls:
        serverNam: db.internal
        peerCertSANz: []
`;
    const tcpCodes = validate('dynamic.yml', tcpYaml).filter((d) => d.code === 'traefik-unknown-key').map((d) => String(d.message));
    assert.equal(tcpCodes.length, 3, tcpCodes.join('\n'));
    assert.ok(tcpCodes.some((m) => m.includes('dialTimeot')));
    assert.ok(tcpCodes.some((m) => m.includes('serverNam')));
    assert.ok(tcpCodes.some((m) => m.includes('peerCertSANz')));

    const toml = `[http.serversTransports.mtls]
  serverNam = "backend.internal"
[tcp.serversTransports.db-mtls.tls]
  peerCertSANz = []
`;
    const tomlCodes = validate('dynamic.toml', toml).filter((d) => d.code === 'traefik-unknown-key').map((d) => String(d.message));
    assert.equal(tomlCodes.length, 2, tomlCodes.join('\n'));
  });

  it('accepts valid HTTP and TCP serversTransports including peerCertSANs and standalone files', () => {
    const valid = `http:
  serversTransports:
    mtls:
      serverName: backend.internal
      rootCAs:
        - /etc/certs/ca.pem
      certificates:
        - certFile: /etc/certs/client.crt
          keyFile: /etc/certs/client.key
      cipherSuites:
        - TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256
      minVersion: VersionTLS12
      maxVersion: VersionTLS13
      curvePreferences:
        - CurveP256
      maxIdleConnsPerHost: 100
      disableHTTP2: false
      peerCertSANs:
        - type: DNSName
          value: backend.internal
        - type: URI
          value: spiffe://example.org/backend
      forwardingTimeouts:
        dialTimeout: 30s
        responseHeaderTimeout: 10s
        readTimeout: 30s
        writeTimeout: 30s
        idleConnTimeout: 60s
        readIdleTimeout: 5s
        pingTimeout: 15s
      spiffe:
        ids:
          - spiffe://example.org/id1
        trustDomain: example.org
tcp:
  serversTransports:
    db-mtls:
      dialTimeout: 30s
      dialKeepAlive: 15s
      terminationDelay: 200ms
      proxyProtocol:
        version: 2
      tls:
        serverName: db.internal
        rootCAs:
          - /etc/certs/ca.pem
        certificates:
          - certFile: /etc/certs/client.crt
            keyFile: /etc/certs/client.key
        peerCertSANs:
          - type: URI
            value: spiffe://example.org/db
        cipherSuites:
          - TLS_ECDHE_ECDSA_WITH_AES_128_GCM_SHA256
        minVersion: VersionTLS12
        maxVersion: VersionTLS13
        curvePreferences:
          - CurveP256
        spiffe:
          ids:
            - spiffe://example.org/db
          trustDomain: example.org
`;
    assert.equal(classifyDocument('/workspace/transports.yml', valid), 'dynamic');
    assert.deepEqual(validate('transports.yml', valid, { certificateDiagnostics: false }), []);
    assert.equal(classifyDocument('/workspace/only-transport.yml', 'http:\n  serversTransports:\n    mtls:\n      serverName: backend.internal\n'), 'dynamic');
  });

  it('completes HTTP and TCP serversTransports options with documented casing', () => {
    const httpOptions = completeAt('dynamic.yml', 'http:\n  serversTransports:\n    mtls:\n      ');
    for (const expected of ['peerCertSANs', 'serverName', 'rootCAs', 'spiffe', 'curvePreferences', 'forwardingTimeouts', 'disableHTTP2']) {
      assert.ok(httpOptions.includes(expected), `missing ${expected} in: ${httpOptions.join(', ')}`);
    }

    const timeouts = completeAt('dynamic.yml', 'http:\n  serversTransports:\n    mtls:\n      forwardingTimeouts:\n        ');
    for (const expected of ['dialTimeout', 'readTimeout', 'writeTimeout', 'responseHeaderTimeout', 'idleConnTimeout']) {
      assert.ok(timeouts.includes(expected), `missing ${expected} in: ${timeouts.join(', ')}`);
    }

    const tcpOptions = completeAt('dynamic.yml', 'tcp:\n  serversTransports:\n    db:\n      ');
    for (const expected of ['dialTimeout', 'dialKeepAlive', 'terminationDelay', 'proxyProtocol', 'tls']) {
      assert.ok(tcpOptions.includes(expected), `missing ${expected} in: ${tcpOptions.join(', ')}`);
    }

    const tcpTlsOptions = completeAt('dynamic.yml', 'tcp:\n  serversTransports:\n    db:\n      tls:\n        ');
    for (const expected of ['peerCertSANs', 'serverName', 'rootCAs', 'spiffe', 'curvePreferences']) {
      assert.ok(tcpTlsOptions.includes(expected), `missing ${expected} in: ${tcpTlsOptions.join(', ')}`);
    }
  });

  it('shows official hover documentation for HTTP and TCP serversTransports', () => {
    const httpDoc = `http:
  serversTransports:
    mtls:
      serverName: backend.internal
      peerCertSANs:
        - type: DNSName
          value: backend.internal
`;
    const sanHover = hoverAt('dynamic.yml', httpDoc, 'peerCertSANs');
    assert.match(sanHover ?? '', /Subject Alternative Names/);
    assert.match(sanHover ?? '', /http\/load-balancing\/serverstransport/);

    const typeHover = hoverAt('dynamic.yml', httpDoc, 'type:');
    assert.match(typeHover ?? '', /DNSName/);

    const tcpDoc = `tcp:
  serversTransports:
    db:
      dialTimeout: 30s
      tls:
        peerCertSANs:
          - type: URI
            value: spiffe://example.org/db
`;
    const tcpHover = hoverAt('dynamic.yml', tcpDoc, 'dialTimeout');
    assert.match(tcpHover ?? '', /tcp\/serverstransport/);
  });

  it('warns on deprecated peerCertURI in 3.8 but not in 2.11, and flags peerCertSANs as 3.8-only in 2.11', () => {
    const httpYaml = `http:
  serversTransports:
    mtls:
      peerCertURI: spiffe://example.org/peer
`;
    const httpDiag38 = validate('dynamic.yml', httpYaml, { version: '3.8' });
    assert.equal(httpDiag38.length, 1);
    assert.equal(httpDiag38[0].code, 'traefik-peercerturi-deprecated');
    assert.equal(httpDiag38[0].severity, DiagnosticSeverity.Warning);
    assert.match(String(httpDiag38[0].message), /peerCertURI.*deprecated.*3\.8.*peerCertSANs/i);
    assert.equal(open('dynamic.yml', httpYaml).getText(httpDiag38[0].range), 'peerCertURI');
    assert.deepEqual(validate('dynamic.yml', httpYaml, { version: '3.8', validate: false }), []);

    // Not deprecated in 2.11
    assert.deepEqual(validate('dynamic.yml', httpYaml, { version: '2.11' }), []);

    // Empty / null peerCertURI treated as unset
    assert.deepEqual(validate('dynamic.yml', 'http:\n  serversTransports:\n    mtls:\n      peerCertURI: ""\n'), []);
    assert.deepEqual(validate('dynamic.yml', 'http:\n  serversTransports:\n    mtls:\n      peerCertURI: null\n'), []);

    // TCP YAML and TOML peerCertURI deprecation in 3.8
    const tcpYaml = `tcp:
  serversTransports:
    db:
      tls:
        peerCertURI: spiffe://example.org/db
`;
    const tcpDiag38 = validate('dynamic.yml', tcpYaml, { version: '3.8' });
    assert.deepEqual(tcpDiag38.map((d) => d.code), ['traefik-peercerturi-deprecated']);

    const toml = `[http.serversTransports.mtls]
  peerCertURI = "spiffe://example.org/peer"
[tcp.serversTransports.db.tls]
  peerCertURI = "spiffe://example.org/db"
`;
    assert.deepEqual(validate('dynamic.toml', toml, { version: '3.8' }).map((d) => d.code), [
      'traefik-peercerturi-deprecated',
      'traefik-peercerturi-deprecated',
    ]);

    // peerCertSANs belongs to 3.8 when validating 2.11
    const sanIn211 = validate('dynamic.yml', `http:
  serversTransports:
    mtls:
      peerCertSANs:
        - type: DNSName
          value: backend.internal
`, { version: '2.11' });
    assert.ok(sanIn211.some((d) => d.code === 'traefik-wrong-version'), sanIn211.map((d) => `${d.code}: ${d.message}`).join('\n'));
  });

  it('does not hijack ordinary YAML mentioning serverName or peerCertURI', () => {
    const plain = 'tls:\n  serverName: example.com\n  peerCertURI: spiffe://example.org/app\n';
    assert.equal(classifyDocument('/workspace/app.yml', plain), 'none');
    assert.deepEqual(validate('app.yml', plain), []);
  });
});
