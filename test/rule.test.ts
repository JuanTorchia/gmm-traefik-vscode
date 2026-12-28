import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { DiagnosticSeverity } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { analyzeDocument } from '../server/src/analyzer';
import { DEFAULT_SETTINGS, ServerSettings } from '../server/src/model';
import { collectWorkspaceDefinitions, provideCodeActions } from '../server/src/providers';
import { validateDocument } from '../server/src/validator';
import { loadDynamicWorkspace } from '../server/src/workspaceIndex';

type Version = ServerSettings['version'];
interface Finding { code: unknown; severity: unknown; message: string; range: string }

function open(name: string, text: string): { document: TextDocument; state: ReturnType<typeof analyzeDocument> } {
  const document = TextDocument.create(`file:///workspace/${name}`, name.endsWith('.toml') ? 'toml' : 'yaml', 1, text);
  return { document, state: analyzeDocument(document) };
}

function ruleFindings(name: string, text: string, version: Version = '3.8', others: string[] = []): Finding[] {
  const { document, state } = open(name, text);
  const definitions = collectWorkspaceDefinitions([state, ...others.map((other) => open('traefik.yml', other).state)]);
  return validateDocument(state, { ...DEFAULT_SETTINGS, version }, definitions, ['/workspace'])
    .filter((item) => String(item.code).startsWith('traefik-rule-'))
    .map((item) => ({ code: item.code, severity: item.severity, message: String(item.message), range: document.getText(item.range) }));
}

function applyQuickFix(name: string, text: string): string | undefined {
  const { document, state } = open(name, text);
  const actions = state.resources.flatMap((resource) => resource.properties.get('rule') ?? [])
    .flatMap((rule) => provideCodeActions(state, document, rule.valueRange, []));
  if (actions.length === 0) return undefined;
  return TextDocument.applyEdits(document, actions.flatMap((action) => action.edit!.changes![document.uri]));
}

const label = (rule: string): string => `services:\n  app:\n    labels:\n      - ${rule}\n`;
const router = (rule: string, protocol = 'http', extra = ''): string => `${protocol}:\n  routers:\n    app:\n      rule: ${rule}\n      service: app@docker\n${extra}`;

describe('router rule syntax', () => {
  // Verdicts of the traefik:v3.8.3 and traefik:v2.11 images for routers in the file provider.
  const verdicts = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'rules', 'verdicts.json'), 'utf8')) as Array<{ protocol: string; rule: string; v2: boolean; v3: boolean }>;

  it('accepts and rejects the same rules as Traefik', () => {
    for (const { protocol, rule, v2, v3 } of verdicts) {
      const text = router(JSON.stringify(rule), protocol);
      assert.equal(ruleFindings('dynamic.yml', text).length === 0, v3, `v3 ${rule}`);
      assert.equal(ruleFindings('dynamic.yml', text, '2.11').length === 0, v2, `v2 ${rule}`);
    }
  });

  for (const [rule, code, message] of [
    ["Host('a.com')", 'traefik-rule-syntax', /single quotes.*backticks/],
    ['Host(a.com)', 'traefik-rule-syntax', /“a\.com” between backticks/],
    ['Host(`a.com`) Path(`/x`)', 'traefik-rule-syntax', /Missing “&&” or “\|\|” before “Path”/],
    ['Host(`a.com`) & Path(`/x`)', 'traefik-rule-syntax', /“&&”, not “&”/],
    ['Host(`a.com`, `b.com`)', 'traefik-rule-version', /2 values is v2 syntax/],
    ['Host:a.com', 'traefik-rule-syntax', /v1 syntax/],
  ] as const) {
    it(`reports ${rule} once in labels, YAML and TOML`, () => {
      const severity = code === 'traefik-rule-version' ? DiagnosticSeverity.Warning : DiagnosticSeverity.Error;
      for (const [name, text] of [
        ['docker-compose.yml', label(`"traefik.http.routers.app.rule=${rule}"`)],
        ['docker-compose.yml', label(`traefik.http.routers.app.rule=${rule} # public`)],
        ['docker-compose.yml', `services:\n  app:\n    labels:\n      traefik.http.routers.app.rule: "${rule}" # public\n`],
        ['dynamic.yml', router(rule)],
        ['dynamic.toml', `[http.routers.app]\nrule = "${rule}"\nservice = "app@docker"\n`],
      ]) {
        const findings = ruleFindings(name, text);
        assert.deepEqual(findings.map((item) => [item.code, item.severity]), [[code, severity]], text);
        assert.match(findings[0].message, message);
        assert.equal(findings[0].range.replace(/^"|"$/g, ''), rule, text);
      }
    });
  }

  it('reads label values as YAML does', () => {
    for (const text of [
      label('"traefik.http.routers.app.rule=Host(\\"a.com\\")"'),
      label('"traefik.http.routers.app.rule=Host(`a.com`) ||\n        Host(`b.com`)"'),
      label('traefik.http.routers.app.rule=Host(`a.com`) # main host'),
      'services:\n  app:\n    labels:\n      traefik.http.routers.app.rule: >-\n        Host(`a.com`) ||\n        Host(`b.com`)\n',
      'services:\n  app:\n    labels:\n      traefik.http.routers.app.rule: "Host(`a.com`)" # main host\n',
    ]) assert.deepEqual(ruleFindings('docker-compose.yml', text), [], text);
    const folded = 'services:\n  app:\n    labels:\n      traefik.http.routers.app.rule: >-\n        Host(`a.com`)\n        Host(`b.com`)\n';
    assert.match(ruleFindings('docker-compose.yml', folded)[0].message, /before “Host”/);
  });

  it('does not judge what variables and templates may replace', () => {
    for (const rule of ['Host(${DOMAINS})', 'Host(`a.com`) ${EXTRA_RULE}', '${RULE}', '$RULE', 'Host(`${DOMAIN:-a.com}`)', 'Host(`{{ domain }}`)', "Host(`{{ domains | join('`) || Host(`') }}`)", 'Host({{ hosts }})', '{{ rule }}']) {
      assert.deepEqual(ruleFindings('docker-compose.yml', label(`"traefik.http.routers.app.rule=${rule}"`)), [], rule);
    }
    for (const rule of ['Host(`{{ env "DOMAIN" }}`)', 'Host({{ .hosts }})', 'Host(`a.com`){{ if .x }} || Host(`b.com`){{ end }}']) {
      assert.deepEqual(ruleFindings('dynamic.yml', router(`'${rule}'`)), [], rule);
    }
    assert.deepEqual(ruleFindings('dynamic.toml', '[http.routers.app]\nrule = "Host(`{{ env `DOMAIN` }}`)"\nservice = "app@docker"\n'), []);
    const quoted = ruleFindings('docker-compose.yml', label('"traefik.http.routers.app.rule=Host(\'${DOMAIN}\')"'));
    assert.match(quoted[0].message, /single quotes/);
    assert.match(ruleFindings('docker-compose.yml', label('"traefik.http.routers.app.rule=Host(${DOMAINS}"'))[0].message, /Unbalanced/);
  });

  it('accepts v2 rules when the router, the image or the static configuration selects v2', () => {
    const rule = 'Host(`a.com`, `b.com`) && Headers(`X-A`, `b`)';
    const text = router(rule);
    assert.equal(ruleFindings('dynamic.yml', text).length, 2);
    assert.deepEqual(ruleFindings('dynamic.yml', text, '2.11'), []);
    assert.deepEqual(ruleFindings('dynamic.yml', router(rule, 'http', '      ruleSyntax: v2\n')), []);
    assert.equal(ruleFindings('dynamic.yml', router(rule, 'http', '      ruleSyntax: v3\n'), '2.11').length, 2);
    assert.deepEqual(ruleFindings('dynamic.yml', text, '3.8', ['core:\n  defaultRuleSyntax: v2\n']), []);
    assert.equal(ruleFindings('dynamic.yml', text, '3.8', ['core:\n  defaultRuleSyntax: v3\n']).length, 2);
    const compose = (image: string, command = ''): string => `services:\n  traefik:\n    image: ${image}\n${command}  app:\n    labels:\n      - traefik.http.routers.app.rule=${rule}\n`;
    assert.deepEqual(ruleFindings('docker-compose.yml', compose('traefik:v2.11')), []);
    assert.equal(ruleFindings('docker-compose.yml', compose('traefik:v3.8')).length, 2);
    assert.deepEqual(ruleFindings('docker-compose.yml', compose('traefik:v3.8', '    command:\n      - --core.defaultRuleSyntax=v2\n')), []);
    assert.match(ruleFindings('docker-compose.yml', compose('traefik:v2.11').replace(rule, "Host('a.com')"))[0].message, /single quotes/);
  });

  it('finds defaultRuleSyntax in files that are not open without taking their entryPoints', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'traefik-rules-'));
    try {
      fs.writeFileSync(path.join(root, 'traefik.yml'), 'entryPoints:\n  web:\n    address: ":80"\ncore:\n  defaultRuleSyntax: v2\n');
      const definitions = collectWorkspaceDefinitions(loadDynamicWorkspace([root]));
      assert.equal(definitions.defaultsToRuleSyntaxV2, true);
      assert.equal(definitions.entryPoints.size, 0);
    } finally {
      fs.rmSync(root, { recursive: true });
    }
  });
});

describe('backtick quick fix', () => {
  for (const [name, before, after] of [
    ['docker-compose.yml', label('"traefik.http.routers.app.rule=Host(\'a.com\') && Path(\'/x\')"'), label('"traefik.http.routers.app.rule=Host(`a.com`) && Path(`/x`)"')],
    ['docker-compose.yml', label("'traefik.http.routers.app.rule=Host(''a.com'')'"), label("'traefik.http.routers.app.rule=Host(`a.com`)'")],
    ['docker-compose.yml', label("traefik.http.routers.app.rule=Host('{{ domain }}') || Host('${DOMAIN}') # it's public"), label("traefik.http.routers.app.rule=Host(`{{ domain }}`) || Host(`${DOMAIN}`) # it's public")],
    ['docker-compose.yml', "services:\n  app:\n    labels:\n      traefik.http.routers.app.rule: Host('a.com')\n", 'services:\n  app:\n    labels:\n      traefik.http.routers.app.rule: Host(`a.com`)\n'],
    ['dynamic.yml', router("Host('a.com')"), router('Host(`a.com`)')],
    ['dynamic.yml', router("'Host(''a.com'') && Path(`/it''s`)'"), router("'Host(`a.com`) && Path(`/it''s`)'")],
    ['dynamic.yml', router(">-\n        Host('a.com') ||\n        Host('b.com')"), router('>-\n        Host(`a.com`) ||\n        Host(`b.com`)')],
    ['dynamic.toml', '[http.routers.app]\nrule = "Host(\'a.com\')"\n', '[http.routers.app]\nrule = "Host(`a.com`)"\n'],
  ]) {
    it(`fixes ${JSON.stringify(before.split('\n').find((line) => line.includes('rule')))} in ${name}`, () => {
      assert.equal(applyQuickFix(name, before), after);
      assert.deepEqual(ruleFindings(name, after), []);
    });
  }

  it('offers nothing for other rules, or when the value has backticks', () => {
    for (const rule of ['Host(`a.com`)', 'Host(a.com)', "Path(`/it's`)", "Host('a`b')"]) assert.equal(applyQuickFix('dynamic.yml', router(rule)), undefined, rule);
    assert.equal(applyQuickFix('dynamic.yml', `x-rule: &rule Host('a.com')\n${router('*rule')}`), undefined);
  });

  it('links the fix to its diagnostic', () => {
    const { document, state } = open('dynamic.yml', router("Host('a.com')"));
    const diagnostics = validateDocument(state, DEFAULT_SETTINGS, collectWorkspaceDefinitions([state]), []);
    const [action] = provideCodeActions(state, document, diagnostics[0].range, diagnostics);
    assert.deepEqual(action.diagnostics?.map((item) => item.code), ['traefik-rule-syntax']);
    assert.deepEqual(provideCodeActions(state, document, { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, []), []);
  });
});
