import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DiagnosticSeverity } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { analyzeDocument } from '../server/src/analyzer';
import { AnalyzedDocument, DEFAULT_SETTINGS, ServerSettings } from '../server/src/model';
import { collectWorkspaceDefinitions } from '../server/src/providers';
import { validateDocument } from '../server/src/validator';
import { loadDynamicWorkspace } from '../server/src/workspaceIndex';

const CODES = new Set(['traefik-invalid-value', 'traefik-empty-option', 'traefik-tcp-tls-required']);

function analyze(name: string, text: string): AnalyzedDocument {
  return analyzeDocument(TextDocument.create(`file:///workspace/${name}`, name.endsWith('.toml') ? 'toml' : 'yaml', 1, text));
}

/** Code and marked text of each finding. The expected results come from Traefik 3.8.3 and 2.11.67. */
function findings(name: string, text: string, { version = '3.8', others = [] }: { version?: ServerSettings['version']; others?: AnalyzedDocument[] } = {}): string[] {
  const state = analyze(name, text);
  const document = TextDocument.create('file:///x', 'yaml', 1, text);
  return validateDocument(state, { ...DEFAULT_SETTINGS, version }, collectWorkspaceDefinitions([state, ...others]), ['/workspace'])
    .filter(({ code }) => CODES.has(String(code)))
    .map(({ code, range }) => `${String(code).replace('traefik-', '')} ${document.getText(range)}`);
}

const middleware = (options: string): string => `http:\n  middlewares:\n    m:\n      ${options}\n`;
const labels = (...lines: string[]): string => `services:\n  app:\n    image: app\n    labels:\n${lines.map((line) => `      - ${line}\n`).join('')}`;
const tcpRouter = (rule: string, ...options: string[]): string => `tcp:\n  routers:\n    db:\n      rule: '${rule}'\n      service: db\n${options.map((option) => `      ${option}\n`).join('')}`;
const DB_RULE = 'HostSNI(`db.example.com`)';

describe('values that make Traefik discard the configuration', () => {
  for (const [options, marked] of [
    ['rateLimit: { average: many }', 'many'],
    ['rateLimit: { average: 1.5 }', '1.5'],
    ['rateLimit: { average: "" }', '""'],
    ['rateLimit: { average: [1] }', '[1]'],
    ['rateLimit: { average: 1, period: 1 minute }', '1 minute'],
    ['rateLimit: { average: 1, period: 1d }', '1d'],
    ['rateLimit: { average: 1, period: 0.5 }', '0.5'],
    ['retry: { attempts: "3x" }', '"3x"'],
    ['headers: { frameDeny: yes }', 'yes'],
    ['headers: { stsSeconds: 99999999999999999999 }', '99999999999999999999'],
    ['errors: { statusRewrites: { "404": ok } }', 'ok'],
  ]) {
    it(`reports ${options}`, () => assert.deepEqual(findings('dynamic.yml', middleware(options)), [`invalid-value ${marked}`]));
  }

  for (const options of [
    'rateLimit: { average: 1_000, burst: 0x10, period: 1m30s }',
    'rateLimit: { average: "10", burst: 1e3, period: 60 }',
    'rateLimit: { average: +5, burst: 0b11, period: 1.5h }',
    'rateLimit: { average: 1, burst: null, period: 1.h.5m }',
    'headers: { frameDeny: "true", stsPreload: 1, sslRedirect: T, stsSeconds: -1 }',
    'buffering: { maxRequestBodyBytes: 9223372036854775807 }',
    'addPrefix: { prefix: 5 }',
    'plugin: { demo: { average: many, headers: {} } }',
    'rateLimit: { average: {{ env "AVERAGE" }}, period: "{{ .period }}" }',
    'rateLimit:\n        average: ${AVERAGE}\n        period: "${PERIOD:-1m}"',
    'rateLimit: { average: ${AVERAGE} }',
  ]) {
    it(`accepts ${options}`, () => assert.deepEqual(findings('dynamic.yml', middleware(options)), []));
  }

  it('reports router, service and transport options, in TOML too', () => {
    assert.deepEqual(findings('dynamic.yml', 'http:\n  routers:\n    my.app:\n      rule: Host(`a.com`)\n      service: app\n      priority: high\n  services:\n    app:\n      loadBalancer:\n        passHostHeader: on\n        servers:\n          - url: http://app\n            weight: heavy\n  serversTransports:\n    t:\n      forwardingTimeouts:\n        dialTimeout: soon\n'),
      ['invalid-value high', 'invalid-value on', 'invalid-value heavy', 'invalid-value soon']);
    assert.deepEqual(findings('dynamic.toml', '[http.routers.app]\n  priority = "high"\n[http.middlewares.m.headers]\n[http.middlewares.n.rateLimit]\n  average = 10\n[http.middlewares.o.headers.customRequestHeaders]\n  X-Demo = ""\n'),
      ['invalid-value "high"', 'empty-option http.middlewares.m.headers']);
  });

  it('points at the alias that brings an invalid value', () => {
    assert.deepEqual(findings('dynamic.yml', 'http:\n  middlewares:\n    a:\n      retry: &retry { attempts: 3x }\n    b:\n      retry: *retry\n'), ['invalid-value 3x', 'invalid-value *retry']);
  });

  it('reads health check intervals as text in 2.11', () => {
    const text = 'http:\n  services:\n    app:\n      loadBalancer:\n        healthCheck:\n          path: /\n          interval: soon\n';
    assert.deepEqual(findings('dynamic.yml', text), ['invalid-value soon']);
    assert.deepEqual(findings('dynamic.yml', text, { version: '2.11' }), []);
  });

  it('rejects a long malformed duration without backtracking', { timeout: 1_000 }, () => {
    const period = `${'99h'.repeat(5_000)}x`;
    assert.deepEqual(findings('dynamic.yml', middleware(`rateLimit: { average: 1, period: ${period} }`)), [`invalid-value ${period}`]);
  });

  it('ignores the later documents of a YAML stream, as Traefik does', () => {
    assert.deepEqual(findings('dynamic.yml', `${middleware('compress: {}')}---\n${middleware('headers: {}')}`), []);
  });

  it('checks Compose labels in list and map syntax', () => {
    assert.deepEqual(findings('docker-compose.yml', labels(
      'traefik.http.routers.app.priority=high',
      '"traefik.http.middlewares.r.ratelimit.period=1 minute" # comment',
      'traefik.http.middlewares.r.retry.attempts=',
      'traefik.http.middlewares.h.headers=true',
      'traefik.http.services.app.loadbalancer.server.weight=x',
    )), ['invalid-value high', 'invalid-value 1 minute', 'invalid-value =', 'empty-option traefik.http.middlewares.h.headers', 'invalid-value x']);
    assert.deepEqual(findings('docker-compose.yml', 'services:\n  app:\n    image: app\n    labels:\n      traefik.http.routers.app.priority: 1_000\n      traefik.http.middlewares.h.headers.framedeny: yes\n'), ['invalid-value yes']);
  });

  it('accepts valid, interpolated and templated labels', () => {
    assert.deepEqual(findings('docker-compose.yml', labels(
      '"traefik.http.routers.app.priority=10" # comment',
      'traefik.http.routers.app.priority=${PRIORITY}',
      'traefik.http.routers.app.priority=$PRIORITY',
      '"traefik.http.middlewares.r.retry.attempts={{ .Task.Slot }}"',
      'traefik.http.middlewares.h.headers.framedeny=true',
      'traefik.http.middlewares.c.compress=true',
      'traefik.http.middlewares.c.compress=',
      'traefik.http.middlewares.p.plugin.demo=',
      'traefik.http.middlewares.s.stripprefix.prefixes=/api',
    )), []);
  });
});

describe('empty middlewares', () => {
  for (const [options, key] of [
    ['headers: {}', 'headers'], ['headers: []', 'headers'], ['headers: true', 'headers'], ['buffering: {}', 'buffering'],
    ['headers: { customRequestHeaders: {} }', 'customRequestHeaders'], ['headers: { customResponseHeaders: { Server: } }', 'customResponseHeaders'],
    ['rateLimit: { average: null }', 'rateLimit'], ['rateLimit: { average: 1, sourceCriterion: {} }', 'sourceCriterion'],
    ['grpcWeb: {}', 'grpcWeb'], ['plugin: {}', 'plugin'],
  ]) {
    it(`reports ${options}`, () => assert.deepEqual(findings('dynamic.yml', middleware(options)), [`empty-option ${key}`]));
  }

  for (const options of ['compress: {}', 'compress: false', 'contentType: {}', 'headers:', '{}', 'chain: { middlewares: [] }', 'plugin: { demo: {} }',
    'ipAllowList: { sourceRange: [10.0.0.1], ipStrategy: {} }', 'headers: { customResponseHeaders: { Server: "" } }',
    'headers: { customRequestHeaders: {{ toJson .headers }} }', 'headers: { {{ .headers }} }', 'headers: ${HEADERS}']) {
    it(`accepts ${options}`, () => assert.deepEqual(findings('dynamic.yml', middleware(options)), []));
  }

  it('reports an empty section, which a null one is not', () => {
    assert.deepEqual(findings('dynamic.yml', 'http:\n  middlewares: {}\n'), ['empty-option middlewares']);
    assert.deepEqual(findings('dynamic.yml', 'http:\n  middlewares:\n    m:\n'), ['empty-option middlewares']);
    assert.deepEqual(findings('dynamic.yml', 'http:\n  routers:\n    a:\n      service: a\n  middlewares:\n'), []);
  });

  it('reports an empty contentType only for 2.11', () => {
    assert.deepEqual(findings('dynamic.yml', middleware('contentType: {}'), { version: '2.11' }), ['empty-option contentType']);
  });
});

describe('TCP routers that match a domain without TLS', () => {
  for (const rule of [DB_RULE, 'HostSNI(`*.example.com`)', `${DB_RULE} && ClientIP(\`10.0.0.1\`)`, `${DB_RULE} || HostSNI(\`*\`)`, `!!${DB_RULE}`, 'HostSNI(`db.${DOMAIN}`)']) {
    it(`reports ${rule}`, () => assert.deepEqual(findings('dynamic.yml', tcpRouter(rule)), [`tcp-tls-required '${rule}'`]));
  }

  for (const rule of ['HostSNI(`*`)', `HostSNI(\`*\`) || ${DB_RULE}`, 'HostSNIRegexp(`^.+$`)', `!${DB_RULE}`, `!(${DB_RULE} && ClientIP(\`10.0.0.1\`))`, 'ClientIP(`10.0.0.1`)', 'HostSNI(`${DOMAIN}`)', 'HostSNI(`{{ env "DOMAIN" }}`)']) {
    it(`accepts ${rule}`, () => assert.deepEqual(findings('dynamic.yml', tcpRouter(rule)), []));
  }

  for (const tls of ['tls: {}', 'tls: true', 'tls: { passthrough: true }', 'tls: { certResolver: }', 'tls: {{ .tls }}', '{{ if .tls }}', '{{ template "tls" . }}']) {
    const lines = tls.startsWith('{{ if') ? [tls, 'tls: {}', '{{ end }}'] : [tls];
    it(`accepts ${tls}`, () => assert.deepEqual(findings('dynamic.yml', tcpRouter(DB_RULE, ...lines)), []));
  }

  for (const tls of ['tls:', 'tls: false']) {
    it(`reports ${tls}, which does not enable TLS`, () => assert.equal(findings('dynamic.yml', tcpRouter(DB_RULE, tls)).length, 1));
  }

  it('reads TOML tables', () => {
    const router = `[tcp.routers.db]\n  rule = "${DB_RULE}"\n  service = "db"\n`;
    assert.equal(findings('dynamic.toml', router).length, 1);
    assert.deepEqual(findings('dynamic.toml', `${router}  [tcp.routers.db.tls]\n`), []);
  });

  it('is an error in a file and a warning in Compose, where another file can add tls', () => {
    const severity = (name: string, text: string): DiagnosticSeverity | undefined => {
      const state = analyze(name, text);
      return validateDocument(state, DEFAULT_SETTINGS, collectWorkspaceDefinitions([state]), []).find(({ code }) => code === 'traefik-tcp-tls-required')?.severity;
    };
    assert.equal(severity('dynamic.yml', tcpRouter(DB_RULE)), DiagnosticSeverity.Error);
    assert.equal(severity('docker-compose.yml', labels(`traefik.tcp.routers.db.rule=${DB_RULE}`)), DiagnosticSeverity.Warning);
  });

  it('reads the tls labels of the router', () => {
    const rule = `traefik.tcp.routers.db.rule=${DB_RULE}`;
    for (const tls of ['"traefik.tcp.routers.db.tls=true" # comment', 'traefik.tcp.routers.db.tls=', 'traefik.tcp.routers.db.tls=${TLS}', 'traefik.tcp.routers.DB.tls.certresolver=le', 'traefik.tcp.routers.${NAME}.tls=true']) {
      assert.deepEqual(findings('docker-compose.yml', labels(rule, tls)), [], tls);
    }
    for (const tls of ['traefik.tcp.routers.other.tls=true', 'traefik.tcp.routers.db.tls=false']) {
      assert.deepEqual(findings('docker-compose.yml', labels(rule, tls)), [`tcp-tls-required ${DB_RULE}`], tls);
    }
  });

  it('reports nothing when labels come from another place', () => {
    const text = labels(`traefik.tcp.routers.db.rule=${DB_RULE}`);
    assert.deepEqual(findings('docker-compose.yml', `${text}    extends:\n      file: base.yml\n      service: db\n`), []);
    assert.deepEqual(findings('docker-compose.yml', `${text}    label_file: ./db.labels\n`), []);
    assert.deepEqual(findings('docker-compose.yml', text, { others: [analyze('docker-compose.prod.yml', labels('traefik.tcp.routers.db.tls=true'))] }), []);
    assert.equal(findings('docker-compose.yml', text, { others: [analyze('dynamic.yml', tcpRouter(DB_RULE, 'tls: {}'))] }).length, 1);
  });

  it('indexes the Compose files of the workspace that are not open', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'traefik-compose-'));
    try {
      fs.writeFileSync(path.join(root, 'docker-compose.prod.yml'), labels('traefik.tcp.routers.db.tls=true', 'traefik.http.services.hidden.loadbalancer.server.port=80'));
      const others = loadDynamicWorkspace([root]);
      assert.deepEqual(findings('docker-compose.yml', labels(`traefik.tcp.routers.db.rule=${DB_RULE}`), { others }), []);
      assert.equal(collectWorkspaceDefinitions(others).services.size, 0);
    } finally {
      fs.rmSync(root, { recursive: true });
    }
  });
});

describe('upstream corpus', () => {
  const corpus = path.join(__dirname, 'fixtures');

  it('has no value that Traefik discards', () => {
    const files = fs.readdirSync(corpus, { recursive: true, encoding: 'utf8' }).filter((file) => /\.(?:ya?ml|toml)$/.test(file));
    const found = files.flatMap((file) => findings(path.basename(file), fs.readFileSync(path.join(corpus, file), 'utf8')).map((finding) => `${file}: ${finding}`));
    assert.ok(files.length > 126);
    assert.deepEqual(found, []);
  });
});
