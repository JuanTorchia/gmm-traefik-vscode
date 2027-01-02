import * as path from 'node:path';
import { Diagnostic, DiagnosticSeverity, Position, Range } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { Alias, isAlias, isMap, isNode, isPair, isScalar, isSeq, Node as YAMLNode, Pair, parseAllDocuments, Scalar, visit, YAMLMap } from 'yaml';
import { AST, getStaticTOMLValue, ParseError, parseTOML } from 'toml-eslint-parser';
import { hasComposeInterpolation, normalizeCatalogPath, splitLabelPath } from './catalog';
import { isDynamicYaml } from './dynamicYaml';
import { AnalyzedDocument, CertificateReference, CommandFlag, DocumentKind, isBasicAuthUsers, Property, TraefikResource } from './model';
import { dynamicPath, optionType } from './optionTypes';
import { isReplicatedRouter, ServiceLabels } from './replicatedRouters';
import { CommandArgument, flagArguments, flagName, flagValues, isTraefikImage, readsEveryArgument, runsTraefik, splitCommand, traefikImageCatalogs } from './traefikCommand';

const TRAEFIK_KINDS = /^\s*kind:\s*(?:IngressRoute|Middleware|IngressRouteTCP|MiddlewareTCP|IngressRouteUDP)\b/im;
const TRAEFIK_API_GROUP = /^traefik\.(?:io|containo\.us)\//;
const COMPOSE_FILE = /^(?:(?:docker-)?compose[^/]*|(?:docker-)?stack(?:[._-][^/]*)?|[^/]+\.(?:docker-)?stack)\.ya?ml$/;
const COMPOSE_CONTENT = /^services\s*:/m;
const COMPOSE_SERVICE_IMAGE = /^\s+(?:image|build)\s*:/m;
const COMPOSE_LABELS_SECTION = /^\s*labels\s*:/m;
const TRAEFIK_LABEL_LINE = /^\s*(?:-\s*)?["']?traefik\./im;
const TRAEFIK_IMAGE = /\bimage["']?\s*:.*traefik/i;
// Traefik ignores its flags when it finds one of these files.
const STATIC_FILE_TARGET = /^\/(?:etc\/traefik\/)?traefik\.(?:ya?ml|toml)$/;
const COMMAND_KEY = /\bcommand["']?\s*:/;
const KUBERNETES_API_VERSION = /^\s*apiVersion\s*:/m;
// A static option, a flag or an environment variable.
const RULE_SYNTAX_V2_DEFAULT = /defaultRuleSyntax["']?[\s:=-]*["']?v2\b/i;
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
  if (/^traefik\.(?:ya?ml|toml)$/.test(base)) {
    if (!COMPOSE_CONTENT.test(text) || !COMPOSE_SERVICE_IMAGE.test(text)) return 'static';
    return isTraefikCompose(text) ? 'compose' : 'none';
  }
  if (COMPOSE_FILE.test(base) && isTraefikCompose(text)) return 'compose';
  if (/^\s*apiVersion:\s*traefik\.io\//im.test(text) && TRAEFIK_KINDS.test(text)) return 'kubernetes';
  if (/\[(?:http|tcp|udp)\.(?:routers|services|middlewares|serverstransports)\./i.test(text)) return 'dynamic';
  if (isDynamicYaml(text)) return 'dynamic';
  return 'none';
}

function isTraefikCompose(text: string): boolean {
  if (KUBERNETES_API_VERSION.test(text)) return false;
  return (COMPOSE_LABELS_SECTION.test(text) && TRAEFIK_LABEL_LINE.test(text)) || (TRAEFIK_IMAGE.test(text) && COMMAND_KEY.test(text));
}

function analyzeYaml(document: TextDocument, fileName: string, kind: DocumentKind): AnalyzedDocument {
  const text = document.getText();
  const parsed = parseAllDocuments(maskGoTemplates(text), { keepSourceTokens: true, uniqueKeys: false });
  const syntaxDiagnostics = parsed.flatMap((yamlDocument) => yamlDocument.errors.map((error) => diagnosticAtOffsets(document, error.pos[0], error.pos[1], error.message, 'traefik-syntax')));
  const properties: Property[] = [];
  for (const [index, yamlDocument] of parsed.entries()) {
    if (!isMap(yamlDocument.contents)) continue;
    const start = properties.length;
    walkYamlMap(yamlDocument.contents, [], [], { document, properties, aliases: new AliasResolver(yamlDocument.contents) });
    if (parsed.length > 1) {
      for (let i = start; i < properties.length; i++) properties[i].yamlDocumentIndex = index;
    }
  }
  return finish(document.uri, fileName, text, kind, properties, syntaxDiagnostics);
}

// Actions that render nothing, or render a block on their own lines, are blanked when they end a line;
// other actions become a scalar placeholder so the surrounding YAML keeps its shape.
const SILENT_GO_ACTION = /^{{-?\s*(?:\/\*|(?:if|else|end|with|range|define|block|break|continue)\b|\$[\w.]*\s*:?=)/;
const BLOCK_GO_ACTION = /\|\s*nindent\s+\d+\s*-?}}$/;
// Actions that choose or repeat the text around them.
const GO_CONTROL = /{{-?\s*(?:if|else|end|with|range|define|block|template|include)\b/;
const PLACEHOLDER = 1;
const BLANK = 2;

function maskGoTemplates(text: string): string {
  const masked = text.split('');
  const state = new Uint8Array(text.length);
  for (const [start, end] of goTemplateSpans(text)) {
    state.fill(BLANK, start, end);
    const action = text.slice(start, end);
    if ((SILENT_GO_ACTION.test(action) || BLOCK_GO_ACTION.test(action)) && endsLine(text, end)) continue;
    const firstLineEnd = action.search(/[\r\n]/);
    const placeholderEnd = firstLineEnd < 0 ? end : start + firstLineEnd;
    state.fill(PLACEHOLDER, start, placeholderEnd);
    for (let index = start; index < placeholderEnd; index++) masked[index] = 'template'[index - start] ?? '_';
  }
  let lineStart = 0;
  for (const line of text.split(/(?<=\n)/)) {
    const lineEnd = lineStart + line.length;
    const onlyTemplates = isTemplateOnlyLine(text, state, lineStart, lineEnd);
    for (let index = lineStart; index < lineEnd; index++) {
      if ((onlyTemplates || state[index] === BLANK) && text[index] !== '\n' && text[index] !== '\r') masked[index] = ' ';
    }
    lineStart = lineEnd;
  }
  return masked.join('');
}

function endsLine(text: string, offset: number): boolean {
  const lineEnd = text.indexOf('\n', offset);
  return text.slice(offset, lineEnd < 0 ? text.length : lineEnd).trim() === '';
}

function isTemplateOnlyLine(text: string, state: Uint8Array, start: number, end: number): boolean {
  let templated = false;
  for (let index = start; index < end; index++) {
    if (state[index]) templated = true;
    else if (!/\s/.test(text[index])) return false;
  }
  return templated;
}

// Go template actions may span lines and contain braces inside strings, raw strings and comments.
function goTemplateSpans(text: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  let start = text.indexOf('{{');
  while (start >= 0) {
    let index = start + 2;
    let end = -1;
    while (index < text.length) {
      const char = text[index];
      if (text.startsWith('}}', index)) { end = index + 2; break; }
      if (text.startsWith('/*', index)) {
        const close = text.indexOf('*/', index + 2);
        index = close < 0 ? index + 2 : close + 2;
      } else if (char === '"' || char === '\'' || char === '`') {
        const close = skipGoString(text, index);
        index = close < 0 ? index + 1 : close;
      } else {
        index++;
      }
    }
    if (end < 0) break;
    spans.push([start, end]);
    start = text.indexOf('{{', end);
  }
  return spans;
}

function skipGoString(text: string, start: number): number {
  const quote = text[start];
  for (let index = start + 1; index < text.length; index++) {
    const char = text[index];
    if (char === quote) return index + 1;
    if (quote !== '`' && char === '\\') index++;
    else if (quote !== '`' && char === '\n') return -1;
  }
  return -1;
}

// Bounds the source text re-read through aliases, so nested aliases cannot expand exponentially.
const MAX_ALIAS_EXPANSION = 2_000_000;

class AliasResolver {
  private readonly targets = new Map<Alias, YAMLNode>();
  private budget = MAX_ALIAS_EXPANSION;

  constructor(root: YAMLNode) {
    const anchors = new Map<string, YAMLNode>();
    visit(root, (_, node) => {
      if (isAlias(node)) {
        const target = anchors.get(node.source);
        // An alias inside the node it points to would recurse forever.
        if (target && nodeOffsets(node)[0] >= nodeOffsets(target)[1]) this.targets.set(node, target);
      } else if (isNode(node) && node.anchor) {
        anchors.set(node.anchor, node);
      }
    });
  }

  resolve(node: unknown): unknown {
    if (!isAlias(node)) return node;
    const target = this.targets.get(node);
    if (!target) return node;
    const [start, end] = nodeOffsets(target);
    this.budget -= end - start;
    return this.budget < 0 ? node : target;
  }
}

interface YamlWalk {
  document: TextDocument;
  properties: Property[];
  aliases: AliasResolver;
  /** Offsets of the outermost alias being expanded; everything below it is reported there. */
  alias?: [number, number];
}

interface YamlEntry {
  key: string;
  pair: Pair<unknown, unknown>;
  walk: YamlWalk;
}

function walkYamlMap(map: YAMLMap<unknown, unknown>, normalizedPath: string[], displayPath: string[], walk: YamlWalk): void {
  for (const { key, pair, walk: entryWalk } of yamlEntries(map, walk)) {
    const { document, properties, aliases, alias } = entryWalk;
    const nextDisplay = [...displayPath, key];
    const nextPath = [...normalizedPath, key.toLowerCase()];
    const keyOffsets = alias ?? nodeOffsets(pair.key);
    const valueOffsets = alias ?? nodeOffsets(pair.value);
    const valueNode = aliases.resolve(pair.value);
    const value = nodeValue(valueNode, entryWalk);
    properties.push({
      path: nextPath,
      displayPath: nextDisplay,
      value,
      valueText: scalarString(valueNode) ?? stringifyValue(value),
      keyRange: offsetsToRange(document, keyOffsets[0], keyOffsets[1]),
      valueRange: offsetsToRange(document, valueOffsets[0], valueOffsets[1]),
      line: document.positionAt(keyOffsets[0]).line,
      ...(alias && { inherited: true }),
      ...templateState(document, valueNode),
    });
    walkYamlNode(valueNode, nextPath, nextDisplay, throughAlias(entryWalk, pair.value));
  }
}

function templateState(document: TextDocument, node: unknown): Pick<Property, 'templated' | 'partial'> {
  if (!isScalar(node)) return {};
  const [start, end] = nodeOffsets(node);
  const source = document.getText().slice(start, end);
  return source.includes('{{') ? { templated: true, partial: GO_CONTROL.test(source) } : {};
}

function walkYamlNode(node: unknown, normalizedPath: string[], displayPath: string[], walk: YamlWalk): void {
  if (isMap(node)) walkYamlMap(node, normalizedPath, displayPath, walk);
  if (isSeq(node)) {
    node.items.forEach((item, index) => {
      const itemNode = walk.aliases.resolve(item);
      walkYamlNode(itemNode, [...normalizedPath, String(index)], [...displayPath, String(index)], throughAlias(walk, item));
    });
  }
}

/** Entries of a map with its merge keys expanded: explicit keys win, then the earliest merged map. */
function yamlEntries(map: YAMLMap<unknown, unknown>, walk: YamlWalk): YamlEntry[] {
  const own: YamlEntry[] = [];
  const merged: YamlEntry[] = [];
  for (const item of map.items) {
    if (!isPair(item)) continue;
    const pair = item as Pair<unknown, unknown>;
    const key = scalarString(pair.key);
    if (key === undefined) continue;
    const inherited = isMergeKey(pair.key) ? mergedEntries(pair.value, walk) : undefined;
    if (inherited) merged.push(...inherited);
    else own.push({ key, pair, walk });
  }
  if (merged.length === 0) return own;
  const seen = new Set(own.map((entry) => entry.key));
  for (const entry of merged) {
    if (seen.has(entry.key)) continue;
    seen.add(entry.key);
    own.push(entry);
  }
  return own;
}

function mergedEntries(source: unknown, walk: YamlWalk): YamlEntry[] | undefined {
  const node = walk.aliases.resolve(source);
  const sourceWalk = throughAlias(walk, source);
  if (isMap(node)) return yamlEntries(node, sourceWalk);
  if (!isSeq(node)) return undefined;
  const entries: YamlEntry[] = [];
  for (const item of node.items) {
    const map = walk.aliases.resolve(item);
    if (!isMap(map)) return undefined;
    entries.push(...yamlEntries(map, throughAlias(sourceWalk, item)));
  }
  return entries;
}

function isMergeKey(key: unknown): boolean {
  return isScalar(key) && key.value === '<<' && key.type === Scalar.PLAIN;
}

function throughAlias(walk: YamlWalk, node: unknown): YamlWalk {
  return isAlias(node) && !walk.alias ? { ...walk, alias: nodeOffsets(node) } : walk;
}

function analyzeToml(document: TextDocument, fileName: string, kind: DocumentKind): AnalyzedDocument {
  const text = document.getText();
  let program: AST.TOMLProgram;
  try {
    program = parseTOML(text);
  } catch (error) {
    if (!(error instanceof ParseError)) throw error;
    return finish(document.uri, fileName, text, kind, [], [diagnosticAtOffsets(document, error.index, error.index + 1, error.message, 'traefik-syntax')]);
  }
  const properties: Property[] = [];
  for (const node of program.body[0].body) {
    if (node.type === 'TOMLKeyValue') {
      walkTomlKeyValue(node, [], document, properties);
      continue;
    }
    const display = node.resolvedKey.map(String);
    properties.push(tomlProperty(document, display, '', node.key, node.key));
    for (const keyValue of node.body) walkTomlKeyValue(keyValue, display, document, properties);
  }
  return finish(document.uri, fileName, text, kind, properties, []);
}

function walkTomlKeyValue(keyValue: AST.TOMLKeyValue, parent: string[], document: TextDocument, properties: Property[]): void {
  const display = [...parent, ...keyValue.key.keys.map((key) => (key.type === 'TOMLBare' ? key.name : key.value))];
  properties.push(tomlProperty(document, display, getStaticTOMLValue(keyValue.value), keyValue.key, keyValue.value));
  walkTomlContent(keyValue.value, display, document, properties);
}

function walkTomlContent(node: AST.TOMLContentNode, display: string[], document: TextDocument, properties: Property[]): void {
  if (node.type === 'TOMLInlineTable') for (const keyValue of node.body) walkTomlKeyValue(keyValue, display, document, properties);
  if (node.type === 'TOMLArray') node.elements.forEach((element, index) => walkTomlContent(element, [...display, String(index)], document, properties));
}

function tomlProperty(document: TextDocument, display: string[], value: unknown, key: AST.TOMLNode, valueNode: AST.TOMLNode): Property {
  return {
    path: display.map((part) => part.toLowerCase()),
    displayPath: display,
    value,
    valueText: stringifyValue(value),
    keyRange: offsetsToRange(document, key.range[0], key.range[1]),
    valueRange: offsetsToRange(document, valueNode.range[0], valueNode.range[1]),
    line: key.loc.start.line - 1,
    ...(typeof value === 'string' && value.includes('{{') && { partial: true }),
  };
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
  const analyzed = finish(document.uri, fileName, document.getText(), 'compose', properties, []);
  const parsedLabels = properties.filter((property) => ['rule', 'tls'].includes(property.path.at(-1)!) || isBasicAuthUsers(property) || optionType(dynamicPath(analyzed, property)) !== undefined);
  const runsTraefikImage = TRAEFIK_IMAGE.test(analyzed.text);
  if (parsedLabels.length === 0 && !(runsTraefikImage && COMMAND_KEY.test(analyzed.text))) return analyzed;

  const masked = maskGoTemplates(analyzed.text);
  const parsed = parseAllDocuments(masked, { keepSourceTokens: true, uniqueKeys: false });
  readLabelValues(document, parsed, parsedLabels);
  const services = composeServices(document, parsed);
  const repeatedRouters = analyzed.resources.filter((resource) => resource.type === 'routers' && (resource.properties.get('rule')?.length ?? 0) > 1);
  if (repeatedRouters.length > 0) {
    const labels = services.flatMap(({ node, walk }) => serviceLabels(node, walk));
    for (const router of repeatedRouters) router.replicated = isReplicatedRouter(router, labels);
  }
  if (!runsTraefikImage) return analyzed;
  const commands = services.flatMap(({ node, walk }) => serviceCommand(node, walk, masked) ?? []);
  analyzed.commandFlags = commands.flatMap(({ flags }) => flags);
  analyzed.serviceOptions = commands.map(({ options }) => options);
  // A Traefik whose options are not all known may define any name.
  if (commands.every(({ complete }) => complete)) {
    const options = analyzed.serviceOptions.flat();
    analyzed.entryPoints = definedNames(options, 'entrypoints');
    // Traefik creates this one by itself for the API, ping and metrics.
    if (analyzed.entryPoints.size > 0) analyzed.entryPoints.add('traefik');
    analyzed.certificateResolvers = definedNames(options, 'certificatesresolvers');
  }
  analyzed.imageVersions = [...new Set(services.flatMap(({ node, walk }) => serviceVersions(node, walk) ?? []))];
  return analyzed;
}

/** Replaces the text of each label on its line with the value YAML gives it: unquoted, unescaped and unfolded. */
function readLabelValues(document: TextDocument, parsed: ReturnType<typeof parseAllDocuments>, labels: readonly Property[]): void {
  const byLine = new Map(labels.map((label) => [label.line, label]));
  const pending = new Set(labels);
  const read = (keyNode: unknown, valueNode: unknown, value: string | undefined): void => {
    const label = byLine.get(document.positionAt(nodeOffsets(keyNode)[0]).line);
    if (!label || value === undefined || !pending.delete(label)) return;
    const [start, end] = nodeOffsets(valueNode);
    const quote = isScalar(valueNode) && (valueNode.type === Scalar.QUOTE_DOUBLE || valueNode.type === Scalar.QUOTE_SINGLE) ? 1 : 0;
    const from = keyNode === valueNode ? document.offsetAt(label.valueRange.start) : start + quote;
    Object.assign(label, { value, valueText: value, valueRange: offsetsToRange(document, from, end - quote), ...templateState(document, valueNode) });
  };
  for (const yamlDocument of parsed) {
    if (yamlDocument.errors.length > 0) continue;
    visit(yamlDocument, {
      Pair: (_, pair) => { read(pair.key, pair.value, scalarString(pair.value)); },
      Seq: (_, sequence) => {
        for (const item of sequence.items) read(item, item, /=([\s\S]*)$/.exec(scalarString(item) ?? '')?.[1]);
      },
    });
  }
  for (const label of pending) label.partial = true;
}

interface ComposeService {
  node: YAMLMap<unknown, unknown>;
  walk: YamlWalk;
}

function composeServices(document: TextDocument, parsed: ReturnType<typeof parseAllDocuments>): ComposeService[] {
  return parsed.flatMap((yamlDocument) => {
    if (yamlDocument.errors.length > 0 || !isMap(yamlDocument.contents)) return [];
    const root: YamlWalk = { document, properties: [], aliases: new AliasResolver(yamlDocument.contents) };
    const services = yamlField(yamlDocument.contents, 'services', root);
    if (!isMap(services?.node)) return [];
    return yamlEntries(services.node, services.walk).flatMap(({ pair, walk }) => {
      const node = walk.aliases.resolve(pair.value);
      return isMap(node) ? { node, walk: throughAlias(walk, pair.value) } : [];
    });
  });
}

/** The labels of the containers and, in Swarm, of the service: a provider reads only one of the two. */
function serviceLabels(service: YAMLMap<unknown, unknown>, walk: YamlWalk): ServiceLabels[] {
  const deploy = yamlField(service, 'deploy', walk);
  const sections = [yamlField(service, 'labels', walk), isMap(deploy?.node) ? yamlField(deploy.node, 'labels', deploy.walk) : undefined];
  return sections.flatMap((section): ServiceLabels[] => {
    if (isMap(section?.node)) {
      return [yamlEntries(section.node, section.walk).map(({ key, pair, walk: entryWalk }) => [key.toLowerCase(), labelText(entryWalk.aliases.resolve(pair.value), walk.document)] as const)];
    }
    if (!isSeq(section?.node)) return [];
    return [section.node.items.map((item) => {
      const text = labelText(section.walk.aliases.resolve(item), walk.document);
      const separator = text.indexOf('=');
      return [text.slice(0, separator).trim().toLowerCase(), text.slice(separator + 1)] as const;
    })];
  });
}

/** Text of a label, with its template actions instead of their placeholders. */
function labelText(node: unknown, document: TextDocument): string {
  const source = document.getText().slice(...nodeOffsets(node));
  return source.includes('{{') ? source.replace(/^(["'])([\s\S]*)\1$/, '$2') : scalarString(node) ?? '';
}

function serviceVersions(service: YAMLMap<unknown, unknown>, walk: YamlWalk): CommandFlag['versions'] | undefined {
  return traefikImageCatalogs(scalarString(yamlField(service, 'image', walk)?.node) ?? '');
}

interface ServiceCommand {
  flags: CommandFlag[];
  options: Property[];
  /** The options are everything this Traefik is configured with. */
  complete: boolean;
}

/** What the flags of a service configure, or undefined when it does not run Traefik. */
function serviceCommand(service: YAMLMap<unknown, unknown>, walk: YamlWalk, masked: string): ServiceCommand | undefined {
  const versions = serviceVersions(service, walk);
  if (!versions && !isTraefikImage(scalarString(yamlField(service, 'image', walk)?.node) ?? '')) return undefined;
  const unknown: ServiceCommand = { flags: [], options: [], complete: false };
  const command = yamlField(service, 'command', walk);
  if (!command || !versions || mountsStaticFile(service, walk)) return unknown;
  const entrypoint = yamlField(service, 'entrypoint', walk);
  if (entrypoint && !runsTraefik(commandArguments(entrypoint, masked).map((argument) => argument.text))) return unknown;
  const text = walk.document.getText();
  const args = commandArguments(command, masked);
  const found = flagArguments(args);
  const values = flagValues(args, found);
  const flags: CommandFlag[] = [];
  const options = new Map<string, Property>();
  for (const [index, { text: argument, start, end }] of found.entries()) {
    // Names rendered by a template are unknown until deployment.
    if (text.slice(start, end) !== masked.slice(start, end)) continue;
    const name = flagName(argument);
    const range = offsetsToRange(walk.document, start, end);
    flags.push({ name, range, versions });
    const displayPath = splitLabelPath(name);
    const path = normalizeCatalogPath(displayPath);
    // The last flag wins when one is repeated.
    options.set(path.join('.'), { path, displayPath, value: values[index], valueText: values[index], keyRange: range, valueRange: range, line: range.start.line });
  }
  const complete = readsEveryArgument(args, found) && flags.length === found.length && !flags.some(({ name }) => hasComposeInterpolation(name));
  return { flags, options: [...options.values()], complete };
}

function mountsStaticFile(service: YAMLMap<unknown, unknown>, walk: YamlWalk): boolean {
  return ['volumes', 'configs'].some((key) => {
    const mounts = yamlField(service, key, walk);
    if (!isSeq(mounts?.node)) return false;
    return mounts.node.items.some((item) => {
      const mount = mounts.walk.aliases.resolve(item);
      const target = isMap(mount)
        ? scalarString(yamlField(mount, 'target', mounts.walk)?.node)
        : /:(\/[^:]*)(?::[^:/]*)?$/.exec(scalarString(mount) ?? '')?.[1];
      return STATIC_FILE_TARGET.test(target ?? '');
    });
  });
}

/** Arguments of a `command` or `entrypoint`; the range of a flag covers its name when it is written literally. */
function commandArguments({ node, walk }: YamlValue, masked: string): CommandArgument[] {
  if (isSeq(node)) {
    return node.items.flatMap((item) => {
      const itemNode = walk.aliases.resolve(item);
      const text = scalarString(itemNode);
      if (text === undefined) return [];
      const [start, end] = throughAlias(walk, item).alias ?? nodeOffsets(itemNode);
      return [locateArgument(text, start, end, masked) ?? { text, start, end }];
    });
  }
  const command = scalarString(node);
  if (command === undefined) return [];
  const [start, end] = walk.alias ?? nodeOffsets(node);
  let cursor = start;
  return splitCommand(command).map((text) => {
    const located = locateArgument(text, cursor, end, masked);
    if (located) cursor = located.end;
    return located ?? { text, start, end };
  });
}

function locateArgument(text: string, from: number, to: number, source: string): CommandArgument | undefined {
  const name = text.split('=', 1)[0];
  const offset = source.slice(from, to).indexOf(name);
  return offset < 0 ? undefined : { text, start: from + offset, end: from + offset + name.length };
}

interface YamlValue {
  node: unknown;
  walk: YamlWalk;
}

function yamlField(map: YAMLMap<unknown, unknown>, key: string, walk: YamlWalk): YamlValue | undefined {
  const entry = yamlEntries(map, walk).find((candidate) => candidate.key === key);
  if (!entry) return undefined;
  const node = entry.walk.aliases.resolve(entry.pair.value);
  if (isScalar(node) && node.value === null) return undefined;
  return { node, walk: throughAlias(entry.walk, entry.pair.value) };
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
    kind: isMap(yamlDocument.contents) && TRAEFIK_API_GROUP.test(scalarString(yamlDocument.contents.get('apiVersion', true)) ?? '')
      ? scalarString(yamlDocument.contents.get('kind', true))
      : undefined,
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
  const entryPoints = definedNames(properties, 'entrypoints');
  const certificateResolvers = definedNames(properties, 'certificatesresolvers');
  return { uri, fileName, text, kind, readsItself: (kind === 'static' || kind === 'dynamic') && readsItself(fileName, properties), properties, commandFlags: [], serviceOptions: [], imageVersions: [], defaultsToRuleSyntaxV2: RULE_SYNTAX_V2_DEFAULT.test(text), resources, entryPoints, certificateResolvers, certificates: collectCertificates(properties), syntaxDiagnostics };
}

function readsItself(fileName: string, properties: readonly Property[]): boolean {
  const option = (name: string): string => properties.find(({ path: parts }) => parts.join('.') === `providers.file.${name}`)?.valueText ?? '';
  // Traefik ignores filename when directory is set.
  if (option('directory')) return false;
  const target = path.win32.basename(option('filename'));
  if (!target) return false;
  // Repositories keep variants of the deployed file, such as prod.traefik.yml or traefik.yml.example.
  return `.${path.basename(fileName).replace(/[-_]/g, '.')}.`.includes(`.${target.replace(/[-_]/g, '.')}.`);
}

function definedNames(properties: readonly Property[], section: string): Set<string> {
  const paths = properties.map((property) => stripLabelPrefix(property.path));
  return new Set(paths.filter((path) => path[0] === section && path[1]).map((path) => path[1].toLowerCase()));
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

function nodeValue(node: unknown, walk: YamlWalk): unknown {
  if (isScalar(node)) return node.value;
  if (isSeq(node)) return node.items.map((item) => nodeValue(walk.aliases.resolve(item), walk));
  if (isMap(node)) {
    return Object.fromEntries(yamlEntries(node, walk).map(({ key, pair }) => [key, nodeValue(walk.aliases.resolve(pair.value), walk)]));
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
  return { uri, fileName, text, kind: 'none', readsItself: false, properties: [], commandFlags: [], serviceOptions: [], imageVersions: [], defaultsToRuleSyntaxV2: RULE_SYNTAX_V2_DEFAULT.test(text), resources: [], entryPoints: new Set(), certificateResolvers: new Set(), certificates: [], syntaxDiagnostics: [] };
}

export function positionContains(range: Range, position: Position): boolean {
  return (position.line > range.start.line || (position.line === range.start.line && position.character >= range.start.character))
    && (position.line < range.end.line || (position.line === range.end.line && position.character <= range.end.character));
}
