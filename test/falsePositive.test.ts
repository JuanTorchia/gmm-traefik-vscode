import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import { describe, it } from 'node:test';
import { CodeActionContext, CodeActionKind, CodeActionTriggerKind, Diagnostic } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { version } from '../package.json';
import { analyzeDocument } from '../server/src/analyzer';
import { REPORT_COMMAND, reportActions, reportUrl } from '../server/src/falsePositive';
import { scanGatewayDocument, validateGatewayDocument } from '../server/src/gateway';
import { DEFAULT_SETTINGS } from '../server/src/model';
import { collectWorkspaceDefinitions } from '../server/src/providers';
import { validateDocument } from '../server/src/validator';

const RANGE = { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } };
const TEMPLATE = fs.readFileSync('.github/ISSUE_TEMPLATE/false_positive.yml', 'utf8');

function diagnostic(code: string | number, source = 'Traefik'): Diagnostic {
  return { range: RANGE, message: 'Unknown Traefik label “traefik.http.routers.intranet.example.com”.', code, source };
}

describe('report false positive', () => {
  it('fills in the rule and the versions, and nothing else', () => {
    const url = new URL(reportUrl('traefik-unknown-key', { ...DEFAULT_SETTINGS, version: '2.11' })!);
    assert.equal(url.origin + url.pathname, 'https://github.com/JuanTorchia/gmm-traefik-vscode/issues/new');
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      template: 'false_positive.yml',
      title: 'False positive: traefik-unknown-key',
      rule: 'traefik-unknown-key',
      'extension-version': version,
      'traefik-version': '2.11',
    });
  });

  it('uses the fields of the issue form', () => {
    const params = [...new URL(reportUrl('traefik-syntax', DEFAULT_SETTINGS)!).searchParams.keys()];
    for (const id of params.filter((name) => name !== 'template' && name !== 'title')) assert.match(TEMPLATE, new RegExp(`^    id: ${id}$`, 'm'));
  });

  it('rejects anything that is not a rule id', () => {
    for (const value of [undefined, 42, '', 'example.com', '/etc/traefik/traefik.yml', 'Unknown Traefik key “intranet”.', 'a-b&body=c']) {
      assert.equal(reportUrl(value, DEFAULT_SETTINGS), undefined, String(value));
    }
  });

  it('passes only the rule id to the command', () => {
    const [action] = reportActions({ diagnostics: [diagnostic('traefik-unknown-key')] });
    assert.deepEqual(action.command, { title: 'Report false positive', command: REPORT_COMMAND, arguments: ['traefik-unknown-key'] });
    assert.equal(action.title, 'Report false positive (traefik-unknown-key)');
  });

  it('is a quick fix that is not preferred, one per rule', () => {
    const actions = reportActions({ diagnostics: [diagnostic('traefik-unknown-key'), diagnostic('tls-weak-cipher'), diagnostic('traefik-unknown-key')] });
    assert.deepEqual(actions.map(({ kind, isPreferred, diagnostics }) => [kind, isPreferred, diagnostics?.length]), [
      [CodeActionKind.QuickFix, undefined, 2],
      [CodeActionKind.QuickFix, undefined, 1],
    ]);
  });

  it('ignores the diagnostics of other extensions', () => {
    assert.deepEqual(reportActions({ diagnostics: [diagnostic('schema-error', 'YAML'), diagnostic(513), { range: RANGE, message: 'x' }] }), []);
  });

  it('is not offered when the editor would apply it by itself', () => {
    const offered = (context: Partial<CodeActionContext>): number => reportActions({ diagnostics: [diagnostic('traefik-syntax')], ...context }).length;
    assert.equal(offered({ triggerKind: CodeActionTriggerKind.Automatic }), 1);
    assert.equal(offered({ only: [CodeActionKind.QuickFix], triggerKind: CodeActionTriggerKind.Invoked }), 1);
    assert.equal(offered({ only: [CodeActionKind.QuickFix], triggerKind: CodeActionTriggerKind.Automatic }), 0);
    assert.equal(offered({ only: [CodeActionKind.Refactor], triggerKind: CodeActionTriggerKind.Invoked }), 0);
  });

  it('covers the diagnostics of the documented examples', () => {
    for (const file of ['static/traefik.yml', 'dynamic/rules.yml', 'compose/compose.security.yml', 'kubernetes/ingressroute-errors.yml', 'gateway-api/gateway.yml']) {
      const document = TextDocument.create(`file:///workspace/${file}`, 'yaml', 1, fs.readFileSync(`examples/${file}`, 'utf8'));
      const state = analyzeDocument(document);
      const gateway = scanGatewayDocument(document);
      const diagnostics = file.startsWith('gateway-api')
        ? validateGatewayDocument(gateway, [gateway])
        : validateDocument(state, DEFAULT_SETTINGS, collectWorkspaceDefinitions([state]), []);
      assert.ok(diagnostics.length > 0, file);
      assert.equal(reportActions({ diagnostics }).flatMap((action) => action.diagnostics ?? []).length, diagnostics.length, file);
    }
  });
});
