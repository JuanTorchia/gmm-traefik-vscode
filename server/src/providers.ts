import {
  CompletionItem,
  CompletionItemKind,
  DocumentSymbol,
  Hover,
  MarkupKind,
  Position,
  Range,
  SymbolKind,
  TextEdit,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { completionChildren, findEntry, getEntries } from './catalog';
import { positionContains } from './analyzer';
import { AnalyzedDocument, ServerSettings, WorkspaceDefinitions } from './model';

export function provideCompletions(document: AnalyzedDocument, textDocument: TextDocument, position: Position, settings: ServerSettings): CompletionItem[] {
  if (!settings.completion || document.kind === 'none' || document.kind === 'kubernetes') return [];
  const line = textDocument.getText({ start: { line: position.line, character: 0 }, end: position });
  if (document.kind === 'compose') return labelCompletions(line, position, settings);
  const kind = document.kind === 'static' ? 'static' : 'dynamic';
  const entries = getEntries(settings.version, kind);
  const parent = inferYamlParent(textDocument.getText(), position.line, line);
  // An explicit edit range makes clients filter on the key being typed, not on their own word boundaries.
  const range = replaceRange(position, /[A-Za-z0-9_-]*$/.exec(line)?.[0].length ?? 0);
  return completionChildren(entries, parent).map((child) => ({
    label: renderKey(child),
    kind: CompletionItemKind.Property,
    detail: `Traefik ${settings.version} ${kind} option`,
    textEdit: TextEdit.replace(range, `${renderKey(child)}: `),
  }));
}

function replaceRange(position: Position, length: number): Range {
  return Range.create(position.line, position.character - length, position.line, position.character);
}

export function provideHover(document: AnalyzedDocument, position: Position, settings: ServerSettings): Hover | undefined {
  const property = document.properties.find((candidate) => positionContains(candidate.keyRange, position));
  if (!property) return undefined;
  const kind = document.kind === 'compose' ? 'labels' : document.kind;
  if (kind !== 'static' && kind !== 'dynamic' && kind !== 'labels') return undefined;
  const entry = findEntry(getEntries(settings.version, kind), property.path);
  if (!entry) return undefined;
  return {
    range: property.keyRange,
    contents: {
      kind: MarkupKind.Markdown,
      value: `**${property.displayPath.join('.')}** · Traefik ${settings.version}\n\n${entry.description}\n\n[Official reference](${entry.source})`,
    },
  };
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
  };
  for (const document of documents) {
    document.entryPoints.forEach((name) => definitions.entryPoints.add(name));
    document.certificateResolvers.forEach((name) => definitions.certificateResolvers.add(name));
    for (const resource of document.resources) {
      if (resource.type !== 'services' && resource.type !== 'middlewares') continue;
      const target = resource.type === 'services' ? definitions.services : definitions.middlewares;
      const names = target.get(resource.protocol) ?? new Set<string>();
      names.add(resource.name.toLowerCase());
      target.set(resource.protocol, names);
    }
  }
  return definitions;
}

function labelCompletions(line: string, position: Position, settings: ServerSettings): CompletionItem[] {
  const lower = line.toLowerCase();
  const start = lower.lastIndexOf('traefik.');
  if (start < 0) return [];
  const typed = lower.slice(start).replace(/[=:].*$/, '');
  const segments = typed.split('.');
  const fragment = segments.pop() ?? '';
  const entries = getEntries(settings.version, 'labels');
  const candidates = new Set<string>();
  for (const entry of entries) {
    const parts = entry.path.split('.');
    if (parts.length <= segments.length) continue;
    const prefixMatches = segments.every((part, index) => parts[index] === part || parts[index] === '_name_');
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
  return known[value] ?? value;
}

function capitalize(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}
