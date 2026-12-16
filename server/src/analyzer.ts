import * as path from 'node:path';
import { Diagnostic, DiagnosticSeverity, Position, Range } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { isMap, isPair, isScalar, isSeq, Node as YAMLNode, Pair, parseAllDocuments, Scalar, YAMLMap, YAMLSeq } from 'yaml';
import { splitLabelPath } from './catalog';
import { AnalyzedDocument, CertificateReference, DocumentKind, Property, TraefikResource } from './model';

const TRAEFIK_KINDS = /^\s*kind:\s*(?:IngressRoute|Middleware|IngressRouteTCP|MiddlewareTCP|IngressRouteUDP)\b/im;
const COMPOSE_FILE = /^(?:(?:docker-)?compose[^/]*|(?:docker-)?stack(?:[._-][^/]*)?|[^/]+\.(?:docker-)?stack)\.ya?ml$/;
const COMPOSE_LABELS_SECTION = /^\s*labels\s*:/m;
const TRAEFIK_LABEL_LINE = /^\s*(?:-\s*)?["']?traefik\./im;
const KUBERNETES_API_VERSION = /^\s*apiVersion\s*:/m;
const LABEL_KEY_PATTERN = 'traefik\\.(?:[A-Za-z0-9_.\\[\\]-]|\\$\\{[^}\\r\\n]+\\}|\\$[A-Za-z_][A-Za-z0-9_]*)+';
const LIST_LABEL = new RegExp(`^\\s*-\\s*["']?(${LABEL_KEY_PATTERN})\\s*=\\s*(.*?)["']?\\s*$`, 'i');
const MAP_LABEL = new RegExp(`^\\s*["']?(${LABEL_KEY_PATTERN})["']?\\s*:\\s*["']?(.*?)["']?\\s*$`, 'i');

export function analyzeDocument(document: TextDocument): AnalyzedDocument {
  const text = document.getText();
  const fileName = fileNameFromUri(document.uri);
  const kind = classifyDocument(fileName, text);
  if (kind === 'none') return empty(document.uri, fileName, text);

  if (kind === 'compose') return analyzeCompose(document, fileName);
  if (kind === 'kubernetes') return analyzeKubernetes(document, fileName);
  if (fileName.toLowerCase().endsWith('.toml')) return analyzeToml(document, fileName, kind);
  return analyzeYaml(document, fileName, kind);
}

export function classifyDocument(fileName: string, text: string): DocumentKind {
  const base = path.basename(fileName).toLowerCase();
  if (/^traefik\.(?:ya?ml|toml)$/.test(base)) return 'static';
  if (COMPOSE_FILE.test(base) && isComposeWithTraefikLabels(text)) return 'compose';
  if (/^\s*apiVersion:\s*traefik\.io\//im.test(text) && TRAEFIK_KINDS.test(text)) return 'kubernetes';
  if (/\[(?:http|tcp|udp)\.(?:routers|services|middlewares|serverstransports)\./i.test(text)) return 'dynamic';
  if (/^(?:http|tcp|udp|tls):\s*$/m.test(text) && /^\s+(?:routers|services|middlewares|serversTransports|certificates|options):\s*$/m.test(text)) return 'dynamic';
  return 'none';
}

function isComposeWithTraefikLabels(text: string): boolean {
  return !KUBERNETES_API_VERSION.test(text) && COMPOSE_LABELS_SECTION.test(text) && TRAEFIK_LABEL_LINE.test(text);
}

function analyzeYaml(document: TextDocument, fileName: string, kind: DocumentKind): AnalyzedDocument {
  const text = document.getText();
  const parsed = parseAllDocuments(maskGoTemplates(text), { keepSourceTokens: true, uniqueKeys: false });
  const syntaxDiagnostics = parsed.flatMap((yamlDocument) => yamlDocument.errors.map((error) => diagnosticAtOffsets(document, error.pos[0], error.pos[1], error.message, 'traefik-syntax')));
  const properties: Property[] = [];
  for (const [index, yamlDocument] of parsed.entries()) {
    if (!isMap(yamlDocument.contents)) continue;
    const start = properties.length;
    walkYamlMap(yamlDocument.contents, [], [], document, properties);
    if (parsed.length > 1) {
      for (let i = start; i < properties.length; i++) properties[i].yamlDocumentIndex = index;
    }
  }
  return finish(document.uri, fileName, text, kind, properties, syntaxDiagnostics);
}

function maskGoTemplates(text: string): string {
  return text.split(/(?<=\n)/).map((line) => {
    if (/^\s*{{.*}}\s*$/.test(line.trimEnd())) return line.replace(/[^\r\n]/g, ' ');
    return line.replace(/{{[^}\n]*}}/g, (template) => 'template'.padEnd(template.length, '_'));
  }).join('');
}

function walkYamlMap(
  map: YAMLMap<unknown, unknown>,
  normalizedPath: string[],
  displayPath: string[],
  document: TextDocument,
  properties: Property[],
): void {
  for (const item of map.items) {
    if (!isPair(item)) continue;
    const pair = item as Pair<unknown, unknown>;
    const key = scalarString(pair.key);
    if (key === undefined) continue;
    const nextDisplay = [...displayPath, key];
    const nextPath = [...normalizedPath, key.toLowerCase()];
    const keyOffsets = nodeOffsets(pair.key);
    const valueOffsets = nodeOffsets(pair.value);
    const value = nodeValue(pair.value);
    const property: Property = {
      path: nextPath,
      displayPath: nextDisplay,
      value,
      valueText: scalarString(pair.value) ?? stringifyValue(value),
      keyRange: offsetsToRange(document, keyOffsets[0], keyOffsets[1]),
      valueRange: offsetsToRange(document, valueOffsets[0], valueOffsets[1]),
      line: document.positionAt(keyOffsets[0]).line,
    };
    properties.push(property);
    if (isMap(pair.value)) walkYamlMap(pair.value, nextPath, nextDisplay, document, properties);
    if (isSeq(pair.value)) walkYamlSequence(pair.value, nextPath, nextDisplay, document, properties);
  }
}

function walkYamlSequence(
  sequence: YAMLSeq<unknown>,
  normalizedPath: string[],
  displayPath: string[],
  document: TextDocument,
  properties: Property[],
): void {
  sequence.items.forEach((item, index) => {
    const pathWithIndex = [...normalizedPath, String(index)];
    const displayWithIndex = [...displayPath, String(index)];
    if (isMap(item)) walkYamlMap(item, pathWithIndex, displayWithIndex, document, properties);
    else if (isSeq(item)) walkYamlSequence(item, pathWithIndex, displayWithIndex, document, properties);
  });
}

function analyzeToml(document: TextDocument, fileName: string, kind: DocumentKind): AnalyzedDocument {
  const text = document.getText();
  const syntaxDiagnostics: Diagnostic[] = [];
  const properties: Property[] = [];
  let table: string[] = [];
  const lines = text.split(/\r?\n/);
  lines.forEach((line, lineNumber) => {
    const significant = line.replace(/#.*$/, '').trim();
    if (significant.startsWith('[') && !/^\[\[?[^\]]+\]\]?$/.test(significant)) {
      syntaxDiagnostics.push({ range: Range.create(lineNumber, 0, lineNumber, Math.max(1, line.length)), severity: DiagnosticSeverity.Error, source: 'Traefik', code: 'traefik-syntax', message: 'Malformed TOML table header.' });
    } else if (significant && !significant.startsWith('[') && !significant.includes('=')) {
      syntaxDiagnostics.push({ range: Range.create(lineNumber, 0, lineNumber, Math.max(1, line.length)), severity: DiagnosticSeverity.Error, source: 'Traefik', code: 'traefik-syntax', message: 'TOML property must contain “=”.' });
    }
    const tableMatch = /^\s*\[\[?([^\]]+)\]\]?\s*(?:#.*)?$/.exec(line);
    if (tableMatch) {
      table = splitTomlPath(tableMatch[1]);
      const keyStart = line.indexOf(tableMatch[1]);
      properties.push(propertyFromLine(document, table, table, '', lineNumber, keyStart, keyStart + tableMatch[1].length, line.length));
      return;
    }
    const assignment = /^\s*([A-Za-z0-9_.-]+)\s*=\s*(.*?)\s*(?:#.*)?$/.exec(line);
    if (!assignment) return;
    const rawKey = assignment[1];
    const segments = splitTomlPath(rawKey);
    const display = [...table, ...segments];
    const keyStart = line.indexOf(rawKey);
    const valueStart = line.indexOf(assignment[2], keyStart + rawKey.length);
    properties.push(propertyFromLine(
      document,
      display.map((part) => part.toLowerCase()),
      display,
      unquote(assignment[2]),
      lineNumber,
      keyStart,
      keyStart + rawKey.length,
      valueStart + assignment[2].length,
      valueStart,
    ));
  });
  return finish(document.uri, fileName, text, kind, properties, syntaxDiagnostics);
}

function analyzeCompose(document: TextDocument, fileName: string): AnalyzedDocument {
  const properties: Property[] = [];
  const lines = document.getText().split(/\r?\n/);
  for (let lineNumber = 0; lineNumber < lines.length; lineNumber += 1) {
    const line = lines[lineNumber];
    const label = extractLabel(line);
    if (!label) continue;
    const pathParts = splitLabelPath(label.key);
    const keyStart = line.toLowerCase().indexOf(label.key.toLowerCase());
    const valueStart = line.indexOf(label.value, keyStart + label.key.length);
    properties.push(propertyFromLine(
      document,
      pathParts.map((part) => part.toLowerCase()),
      pathParts,
      label.value,
      lineNumber,
      keyStart,
      keyStart + label.key.length,
      valueStart + label.value.length,
      valueStart,
    ));
  }
  return finish(document.uri, fileName, document.getText(), 'compose', properties, []);
}

function analyzeKubernetes(document: TextDocument, fileName: string): AnalyzedDocument {
  const analyzed = analyzeYaml(document, fileName, 'kubernetes');
  tagResourceKinds(document, analyzed.properties);
  const kindProperty = analyzed.properties.find((property) => property.path.join('.') === 'kind');
  const kind = kindProperty?.valueText ?? 'Traefik resource';
  const name = analyzed.properties.find((property) => property.path.join('.') === 'metadata.name')?.valueText ?? kind;
  analyzed.resources.push({
    protocol: /tcp/i.test(kind) ? 'tcp' : /udp/i.test(kind) ? 'udp' : 'http',
    type: /middleware/i.test(kind) ? 'middlewares' : 'routers',
    name,
    range: kindProperty?.keyRange ?? Range.create(0, 0, 0, 1),
    properties: new Map(),
  });
  return analyzed;
}

function tagResourceKinds(document: TextDocument, properties: Property[]): void {
  const ranges = parseAllDocuments(maskGoTemplates(document.getText())).map((yamlDocument) => ({
    start: yamlDocument.range[0],
    end: yamlDocument.range[2],
    kind: isMap(yamlDocument.contents) ? scalarString(yamlDocument.contents.get('kind', true)) : undefined,
  }));
  for (const property of properties) {
    const offset = document.offsetAt(property.keyRange.start);
    property.resourceKind = ranges.find((range) => offset >= range.start && offset < range.end)?.kind;
  }
}

function finish(
  uri: string,
  fileName: string,
  text: string,
  kind: DocumentKind,
  properties: Property[],
  syntaxDiagnostics: Diagnostic[],
): AnalyzedDocument {
  const resources = collectResources(properties, kind);
  const entryPoints = new Set<string>();
  const certificateResolvers = new Set<string>();
  for (const property of properties) {
    const pathParts = stripLabelPrefix(property.path);
    if (pathParts[0] === 'entrypoints' && pathParts[1]) entryPoints.add(pathParts[1].toLowerCase());
    if (pathParts[0] === 'certificatesresolvers' && pathParts[1]) certificateResolvers.add(pathParts[1].toLowerCase());
  }
  return { uri, fileName, text, kind, properties, resources, entryPoints, certificateResolvers, certificates: collectCertificates(properties), syntaxDiagnostics };
}

function collectResources(properties: Property[], kind: DocumentKind): TraefikResource[] {
  const resourceMap = new Map<string, TraefikResource>();
  for (const property of properties) {
    let parts = stripLabelPrefix(property.path);
    if (kind === 'kubernetes') continue;
    if (!['http', 'tcp', 'udp'].includes(parts[0] ?? '')) continue;
    if (!['routers', 'services', 'middlewares'].includes(parts[1] ?? '') || !parts[2]) continue;
    const protocol = parts[0] as TraefikResource['protocol'];
    const type = parts[1] as TraefikResource['type'];
    const name = property.displayPath[property.path.length - parts.length + 2] ?? parts[2];
    const key = `${protocol}.${type}.${name.toLowerCase()}`;
    let resource = resourceMap.get(key);
    if (!resource) {
      resource = { protocol, type, name, range: property.keyRange, properties: new Map() };
      resourceMap.set(key, resource);
    }
    const field = parts.slice(3).join('.');
    const existing = resource.properties.get(field) ?? [];
    existing.push(property);
    resource.properties.set(field, existing);
  }
  return [...resourceMap.values()];
}

function collectCertificates(properties: Property[]): CertificateReference[] {
  const references = new Map<string, CertificateReference>();
  for (const property of properties) {
    const parts = stripLabelPrefix(property.path);
    const certIndex = parts.findIndex((part) => part === 'certificates');
    if (certIndex < 0 || !/^\d+$/.test(parts[certIndex + 1] ?? '')) continue;
    const id = parts.slice(0, certIndex + 2).join('.');
    const field = parts[certIndex + 2];
    const current = references.get(id) ?? { certFile: '', range: property.valueRange };
    if (field === 'certfile') { current.certFile = property.valueText; current.range = property.valueRange; }
    if (field === 'keyfile') current.keyFile = property.valueText;
    references.set(id, current);
  }
  return [...references.values()].filter((reference) => reference.certFile.length > 0);
}

function extractLabel(line: string): { key: string; value: string } | undefined {
  const list = LIST_LABEL.exec(line);
  if (list) return { key: list[1], value: trimQuote(list[2]) };
  const map = MAP_LABEL.exec(line);
  return map ? { key: map[1], value: trimQuote(map[2]) } : undefined;
}

function propertyFromLine(
  document: TextDocument,
  normalizedPath: string[],
  displayPath: string[],
  value: string,
  line: number,
  keyStart: number,
  keyEnd: number,
  valueEnd: number,
  explicitValueStart?: number,
): Property {
  const valueStart = explicitValueStart ?? keyEnd;
  return {
    path: normalizedPath,
    displayPath,
    value,
    valueText: value,
    keyRange: Range.create(line, Math.max(0, keyStart), line, Math.max(keyStart + 1, keyEnd)),
    valueRange: Range.create(line, Math.max(0, valueStart), line, Math.max(valueStart + 1, valueEnd)),
    line,
  };
}

function nodeOffsets(node: unknown): [number, number] {
  if (node && typeof node === 'object' && 'range' in node) {
    const range = (node as YAMLNode).range;
    if (range) return [range[0], range[1]];
  }
  return [0, 1];
}

function nodeValue(node: unknown): unknown {
  if (isScalar(node)) return (node as Scalar<unknown>).value;
  if (isSeq(node)) return (node as YAMLSeq<unknown>).items.map(nodeValue);
  if (isMap(node)) {
    const result: Record<string, unknown> = {};
    for (const item of (node as YAMLMap<unknown, unknown>).items) {
      if (isPair(item)) {
        const key = scalarString((item as Pair<unknown, unknown>).key);
        if (key !== undefined) result[key] = nodeValue((item as Pair<unknown, unknown>).value);
      }
    }
    return result;
  }
  return undefined;
}

function scalarString(node: unknown): string | undefined {
  if (isScalar(node)) return String((node as Scalar<unknown>).value ?? '');
  return undefined;
}

function offsetsToRange(document: TextDocument, start: number, end: number): Range {
  return Range.create(document.positionAt(start), document.positionAt(Math.max(start + 1, end)));
}

function diagnosticAtOffsets(document: TextDocument, start: number, end: number, message: string, code: string): Diagnostic {
  return { range: offsetsToRange(document, start, end), severity: DiagnosticSeverity.Error, source: 'Traefik', code, message };
}

function splitTomlPath(value: string): string[] {
  return value.split('.').map((part) => unquote(part.trim())).filter(Boolean);
}

function unquote(value: string): string {
  return value.replace(/^(?:"([\s\S]*)"|'([\s\S]*)')$/, '$1$2');
}

function trimQuote(value: string): string {
  return value.trim().replace(/(["'])\s*$/, '');
}

function stringifyValue(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

function stripLabelPrefix(pathParts: string[]): string[] {
  return pathParts[0] === 'traefik' ? pathParts.slice(1) : pathParts;
}

function fileNameFromUri(uri: string): string {
  try { return decodeURIComponent(new URL(uri).pathname); } catch { return uri; }
}

function empty(uri: string, fileName: string, text: string): AnalyzedDocument {
  return { uri, fileName, text, kind: 'none', properties: [], resources: [], entryPoints: new Set(), certificateResolvers: new Set(), certificates: [], syntaxDiagnostics: [] };
}

export function positionContains(range: Range, position: Position): boolean {
  return (position.line > range.start.line || (position.line === range.start.line && position.character >= range.start.character))
    && (position.line < range.end.line || (position.line === range.end.line && position.character <= range.end.character));
}
