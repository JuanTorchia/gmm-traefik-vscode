import {
  CodeAction,
  CodeActionKind,
  CompletionItem,
  CompletionItemKind,
  Diagnostic,
  DocumentSymbol,
  Hover,
  MarkupKind,
  Position,
  Range,
  SymbolKind,
  TextEdit,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { completionChildren, crdCatalogPath, findEntry, getEntries, hasComposeInterpolation, keyCasing, normalizeCatalogPath, splitLabelPath } from './catalog';
import { positionContains } from './analyzer';
import { unescapedHashDollars } from './composeHash';
import { backtickEdits, parseRule } from './rule';
import { AnalyzedDocument, enablesTls, isBasicAuthUsers, optionKind, Property, propertyValues, routerRules, ServerSettings, TraefikResource, WorkspaceDefinitions } from './model';

export function provideCompletions(document: AnalyzedDocument, textDocument: TextDocument, position: Position, settings: ServerSettings): CompletionItem[] {
  if (!settings.completion || document.kind === 'none') return [];
  const line = textDocument.getText({ start: { line: position.line, character: 0 }, end: position });
  if (document.kind === 'compose') return labelCompletions(line, position, settings);
  const text = textDocument.getText();
  let parent = inferYamlParent(text, position.line, line);
  let kind: 'static' | 'dynamic' | 'crd' = optionKind(document, parent) === 'static' ? 'static' : 'dynamic';
  if (document.kind === 'kubernetes') {
    const crdPath = crdCatalogPath(resourceKindAt(text, position.line), parent);
    if (!crdPath) return [];
    parent = crdPath;
    kind = 'crd';
  }
  const entries = document.readsItself && parent.length === 0
    ? [...getEntries(settings.version, 'static'), ...getEntries(settings.version, 'dynamic').filter(({ path }) => optionKind(document, [path.split('.')[0]]) === 'dynamic')]
    : getEntries(settings.version, kind);
  // An explicit edit range makes clients filter on the key being typed, not on their own word boundaries.
  const range = replaceRange(position, /[A-Za-z0-9_-]*$/.exec(line)?.[0].length ?? 0);
  return completionChildren(entries, parent).map((child) => ({
    label: renderKey(child),
    kind: CompletionItemKind.Property,
    detail: `Traefik ${settings.version} ${kind === 'crd' ? 'CRD' : kind} option`,
    textEdit: TextEdit.replace(range, `${renderKey(child)}: `),
  }));
}

function resourceKindAt(text: string, lineNumber: number): string | undefined {
  const lines = text.split(/\r?\n/);
  let start = lineNumber;
  while (start > 0 && !/^---/.test(lines[start])) start -= 1;
  let end = lineNumber + 1;
  while (end < lines.length && !/^---/.test(lines[end])) end += 1;
  for (const line of lines.slice(start, end)) {
    const match = /^kind:\s*["']?([A-Za-z]+)/.exec(line);
    if (match) return match[1];
  }
  return undefined;
}

function replaceRange(position: Position, length: number): Range {
  return Range.create(position.line, position.character - length, position.line, position.character);
}

export function provideHover(document: AnalyzedDocument, position: Position, settings: ServerSettings): Hover | undefined {
  const property = document.properties.find((candidate) => !candidate.inherited && positionContains(candidate.keyRange, position));
  if (!property) return undefined;
  const option = optionKind(document, property.path);
  const kind = option === 'compose' ? 'labels' : option === 'kubernetes' ? 'crd' : option;
  if (kind !== 'static' && kind !== 'dynamic' && kind !== 'labels' && kind !== 'crd') return undefined;
  const catalogPath = kind === 'crd' ? crdCatalogPath(property.resourceKind, property.path) : normalizeCatalogPath(property.path);
  if (!catalogPath) return undefined;
  const entry = findEntry(getEntries(settings.version, kind), catalogPath);
  if (!entry) return undefined;
  return {
    range: property.keyRange,
    contents: {
      kind: MarkupKind.Markdown,
      value: `**${property.displayPath.join('.')}** · Traefik ${settings.version}\n\n${entry.description}\n\n[Official reference](${entry.source})`,
    },
  };
}

export function provideCodeActions(document: AnalyzedDocument, textDocument: TextDocument, range: Range, diagnostics: Diagnostic[]): CodeAction[] {
  return [
    ...quoteFixes(document, textDocument, range, diagnostics),
    ...hashFixes(document, textDocument, range, diagnostics),
  ];
}

function overlaps(property: Property, range: Range): boolean {
  return positionContains(property.valueRange, range.start) || positionContains(range, property.valueRange.start);
}

function hashFixes(document: AnalyzedDocument, textDocument: TextDocument, range: Range, diagnostics: Diagnostic[]): CodeAction[] {
  if (document.kind !== 'compose') return [];
  return document.properties.filter((property) => isBasicAuthUsers(property) && overlaps(property, range)).flatMap((property) => {
    const dollars = unescapedHashDollars(textDocument.getText(property.valueRange));
    if (dollars.length === 0) return [];
    const offset = textDocument.offsetAt(property.valueRange.start);
    return {
      title: 'Escape “$” as “$$” in the password hash',
      kind: CodeActionKind.QuickFix,
      isPreferred: true,
      diagnostics: diagnostics.filter((diagnostic) => diagnostic.code === 'traefik-unescaped-hash' && positionContains(property.valueRange, diagnostic.range.start)),
      edit: { changes: { [document.uri]: dollars.map((dollar) => TextEdit.insert(textDocument.positionAt(offset + dollar), '$')) } },
    };
  });
}

function quoteFixes(document: AnalyzedDocument, textDocument: TextDocument, range: Range, diagnostics: Diagnostic[]): CodeAction[] {
  return routerRules(document).flatMap(({ property: rule }) => {
    if (!overlaps(rule, range)) return [];
    const edits = backtickEdits(rule.valueText, parseRule(rule.valueText).singleQuoted, textDocument.getText(rule.valueRange));
    if (!edits) return [];
    const offset = textDocument.offsetAt(rule.valueRange.start);
    return {
      title: 'Replace single quotes with backticks',
      kind: CodeActionKind.QuickFix,
      isPreferred: true,
      diagnostics: diagnostics.filter((diagnostic) => diagnostic.code === 'traefik-rule-syntax' && positionContains(rule.valueRange, diagnostic.range.start)),
      edit: { changes: { [document.uri]: edits.map(([start, end]) => TextEdit.replace(Range.create(textDocument.positionAt(offset + start), textDocument.positionAt(offset + end)), '`')) } },
    };
  });
}

export function provideSymbols(document: AnalyzedDocument): DocumentSymbol[] {
  const groups = new Map<string, DocumentSymbol>();
  for (const resource of document.resources) {
    const groupName = `${resource.protocol.toUpperCase()} ${capitalize(resource.type)}`;
    let group = groups.get(groupName);
    if (!group) {
      group = { name: groupName, kind: SymbolKind.Namespace, range: resource.range, selectionRange: resource.range, children: [] };
      groups.set(groupName, group);
    }
    group.children?.push({
      name: resource.name,
      detail: `${resource.protocol}.${resource.type}`,
      kind: resource.type === 'routers' ? SymbolKind.Event : resource.type === 'services' ? SymbolKind.Interface : SymbolKind.Function,
      range: resource.range,
      selectionRange: resource.range,
    });
  }
  return [...groups.values()];
}

export function collectWorkspaceDefinitions(documents: Iterable<AnalyzedDocument>): WorkspaceDefinitions {
  const definitions: WorkspaceDefinitions = {
    entryPoints: new Set(),
    certificateResolvers: new Set(),
    services: new Map(),
    middlewares: new Map(),
    parentRouters: new Set(),
    composeTlsRouters: new Set(),
    defaultsToRuleSyntaxV2: false,
  };
  for (const document of documents) {
    definitions.defaultsToRuleSyntaxV2 ||= document.defaultsToRuleSyntaxV2;
    document.entryPoints.forEach((name) => definitions.entryPoints.add(name));
    document.certificateResolvers.forEach((name) => definitions.certificateResolvers.add(name));
    for (const resource of document.resources) {
      if (document.kind === 'compose' && resource.protocol === 'tcp' && resource.type === 'routers' && enablesTls(resource)) definitions.composeTlsRouters.add(resource.name.toLowerCase());
      parentRouterNames(resource).forEach((name) => definitions.parentRouters.add(name));
      if (resource.type !== 'services' && resource.type !== 'middlewares') continue;
      const target = resource.type === 'services' ? definitions.services : definitions.middlewares;
      const names = target.get(resource.protocol) ?? new Set<string>();
      names.add(resource.name.toLowerCase());
      target.set(resource.protocol, names);
    }
  }
  return definitions;
}

function parentRouterNames(resource: TraefikResource): string[] {
  if (resource.type !== 'routers' || resource.protocol !== 'http') return [];
  return propertyValues(resource.properties.get('parentrefs')?.[0])
    .map((reference) => reference.toLowerCase().replace(/@file$/, ''))
    .filter((name) => name !== resource.name.toLowerCase());
}

function labelCompletions(line: string, position: Position, settings: ServerSettings): CompletionItem[] {
  const lower = line.toLowerCase();
  const start = lower.lastIndexOf('traefik.');
  if (start < 0) return [];
  const typed = stripLabelValue(lower.slice(start));
  const segments = splitLabelPath(typed);
  const fragment = segments.pop() ?? '';
  const entries = getEntries(settings.version, 'labels');
  const candidates = new Set<string>();
  for (const entry of entries) {
    const parts = entry.path.split('.');
    if (parts.length <= segments.length) continue;
    const prefixMatches = segments.every((part, index) => parts[index] === part || parts[index] === '_name_' || hasComposeInterpolation(part));
    if (!prefixMatches) continue;
    const child = parts[segments.length];
    if (!['_name_', '_index_', '**'].includes(child) && child.startsWith(fragment)) candidates.add(child);
  }
  // Replace only the segment after the last dot; without a range JetBrains IDEs treat the whole label as the prefix.
  const range = replaceRange(position, fragment.length);
  return [...candidates].sort().map((candidate) => ({
    label: candidate,
    kind: CompletionItemKind.Property,
    detail: `Traefik ${settings.version} label segment`,
    textEdit: TextEdit.replace(range, candidate),
  }));
}

function stripLabelValue(text: string): string {
  let braceDepth = 0;
  for (let index = 0; index < text.length; index += 1) {
    if (text[index] === '$' && text[index + 1] === '{') {
      braceDepth += 1;
      index += 1;
    } else if (text[index] === '}' && braceDepth > 0) {
      braceDepth -= 1;
    } else if (braceDepth === 0 && (text[index] === '=' || text[index] === ':')) {
      return text.slice(0, index);
    }
  }
  return text;
}

function inferYamlParent(text: string, lineNumber: number, currentLine: string): string[] {
  const lines = text.split(/\r?\n/);
  const currentIndent = currentLine.match(/^\s*/)?.[0].length ?? 0;
  const stack: Array<{ indent: number; key: string }> = [];
  for (let index = 0; index < lineNumber; index += 1) {
    const line = lines[index];
    const match = /^(\s*)(?:-\s*)?([A-Za-z0-9_.-]+)\s*:\s*(?:#.*)?$/.exec(line);
    if (!match) continue;
    const indent = match[1].length;
    while (stack.length && stack.at(-1)!.indent >= indent) stack.pop();
    stack.push({ indent, key: match[2].toLowerCase() });
  }
  while (stack.length && stack.at(-1)!.indent >= currentIndent) stack.pop();
  return stack.map((entry) => entry.key);
}

function renderKey(value: string): string {
  const known: Record<string, string> = {
    entrypoints: 'entryPoints', certificatesresolvers: 'certificatesResolvers', loadbalancer: 'loadBalancer',
    certresolver: 'certResolver', rulesyntax: 'ruleSyntax', ciphersuites: 'cipherSuites', minversion: 'minVersion',
    maxversion: 'maxVersion', certfile: 'certFile', keyfile: 'keyFile', serverstransports: 'serversTransports',
  };
  return known[value] ?? keyCasing(value) ?? value;
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
