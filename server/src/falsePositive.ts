import { CodeAction, CodeActionContext, CodeActionKind, CodeActionTriggerKind, Diagnostic } from 'vscode-languageserver/node';
import { version } from '../../package.json';
import { ServerSettings } from './model';

export const REPORT_COMMAND = 'traefik.reportFalsePositive';

const NEW_ISSUE_URL = 'https://github.com/JuanTorchia/gmm-traefik-vscode/issues/new';
const SOURCES = new Set(['Traefik', 'Gateway API']);

/** One action per rule. They come after the fixes and are never preferred, so they do not take the place of a fix. */
export function reportActions({ diagnostics, only, triggerKind }: CodeActionContext): CodeAction[] {
  // An automatic request for a kind of action applies every result, as `editor.codeActionsOnSave` does.
  if (only && (triggerKind === CodeActionTriggerKind.Automatic || !only.includes(CodeActionKind.QuickFix))) return [];
  const byRule = new Map<string, Diagnostic[]>();
  for (const diagnostic of diagnostics) {
    const { code, source } = diagnostic;
    if (!isRuleId(code) || !SOURCES.has(source ?? '')) continue;
    byRule.set(code, [...byRule.get(code) ?? [], diagnostic]);
  }
  return Array.from(byRule, ([rule, reported]) => ({
    title: `Report false positive (${rule})`,
    kind: CodeActionKind.QuickFix,
    diagnostics: reported,
    command: { title: 'Report false positive', command: REPORT_COMMAND, arguments: [rule] },
  }));
}

/** Link to a new issue. The rule and the versions are all it holds: messages can quote the configuration. */
export function reportUrl(rule: unknown, settings: ServerSettings): string | undefined {
  if (!isRuleId(rule)) return undefined;
  const query = new URLSearchParams({
    template: 'false_positive.yml',
    title: `False positive: ${rule}`,
    rule,
    'extension-version': version,
    'traefik-version': settings.version,
  });
  return `${NEW_ISSUE_URL}?${query}`;
}

function isRuleId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(value);
}
