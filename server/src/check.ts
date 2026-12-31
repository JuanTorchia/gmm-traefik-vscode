import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Diagnostic, DiagnosticSeverity } from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { analyzeDocument } from './analyzer';
import { GatewayDocument, isGatewayYaml, scanGatewayDocument, validateGatewayDocument } from './gateway';
import { loadGatewayWorkspace } from './gateway/workspace';
import { AnalyzedDocument, ServerSettings } from './model';
import { collectWorkspaceDefinitions } from './providers';
import { validateDocument } from './validator';
import { MAX_FILES, readWorkspaceFile, readWorkspaceFiles, WorkspaceFile } from './workspaceFiles';
import { loadDynamicWorkspace } from './workspaceIndex';

const CONFIG_FILE = /\.(?:ya?ml|toml)$/i;
const SEVERITIES = { error: DiagnosticSeverity.Error, warning: DiagnosticSeverity.Warning, notice: DiagnosticSeverity.Information };

export interface CheckResult {
  lines: string[];
  hasErrors: boolean;
}

/** Report what an editor with all of `paths` open and `root` as its workspace would show. */
export function checkPaths(paths: readonly string[], root: string, settings: ServerSettings): CheckResult {
  const files = new Map(paths.flatMap((item) => readPath(path.resolve(root, item))).map((file) => [realPath(file.path), file]));
  const documents: AnalyzedDocument[] = [];
  const gateways: GatewayDocument[] = [];
  for (const { path: file, text } of files.values()) {
    const document = TextDocument.create(pathToFileURL(file).href, /\.toml$/i.test(file) ? 'toml' : 'yaml', 0, text);
    if (isGatewayYaml(text)) gateways.push(scanGatewayDocument(document));
    else documents.push(analyzeDocument(document));
  }

  const isUnchecked = ({ uri }: { uri: string }): boolean => !files.has(realPath(fileURLToPath(uri)));
  const definitions = collectWorkspaceDefinitions([...documents, ...loadDynamicWorkspace([root]).filter(isUnchecked)]);
  const gatewayWorkspace = [...gateways, ...loadGatewayWorkspace([root]).filter(isUnchecked)];
  const reports = [
    ...documents.filter(({ kind }) => kind !== 'none').map((document) => ({ uri: document.uri, diagnostics: validateDocument(document, settings, definitions, [root]) })),
    ...gateways.map((document) => ({ uri: document.uri, diagnostics: validateGatewayDocument(document, gatewayWorkspace) })),
  ].map(({ uri, diagnostics }) => ({ file: path.relative(root, fileURLToPath(uri)).split(path.sep).join('/'), diagnostics }));

  const found = reports.flatMap(({ diagnostics }) => diagnostics);
  const counts = Object.entries(SEVERITIES).map(([name, severity]) => count(found.filter((item) => item.severity === severity).length, name));
  return {
    lines: [
      ...reports.sort((a, b) => a.file < b.file ? -1 : 1).flatMap(({ file, diagnostics }) => diagnostics.sort(byPosition).map((item) => format(file, item))),
      reports.length > 0
        ? `${counts.join(', ')} in ${count(reports.length, 'Traefik file')}.`
        : `No Traefik configuration in ${count(files.size, 'file')}.`,
    ],
    hasErrors: found.some(({ severity }) => severity === DiagnosticSeverity.Error),
  };
}

function readPath(file: string): WorkspaceFile[] {
  if (fs.statSync(file).isDirectory()) {
    const files = readWorkspaceFiles([file], CONFIG_FILE);
    if (files.length >= MAX_FILES) throw new Error(`${file} has more than ${MAX_FILES} YAML and TOML files. Check a smaller directory.`);
    return files;
  }
  const text = readWorkspaceFile(file);
  if (text === undefined) throw new Error(`Cannot read ${file}, or it is larger than 2 MB.`);
  return [{ path: file, text }];
}

/** Two spellings of a path must not count as two files: Gateway API routes would look duplicated. */
function realPath(file: string): string {
  return fs.realpathSync.native(file);
}

function byPosition({ range: { start: a } }: Diagnostic, { range: { start: b } }: Diagnostic): number {
  return a.line - b.line || a.character - b.character;
}

function format(file: string, { range, severity, message, code }: Diagnostic): string {
  const name = Object.entries(SEVERITIES).find(([, value]) => value === severity)?.[0];
  // YAML syntax errors carry a code frame below the first line.
  const summary = String(message).split('\n')[0].replace(/:$/, '');
  return `${file}:${range.start.line + 1}:${range.start.character + 1}: ${name}: ${summary} [${code}]`.replace(/\p{Cc}/gu, ' ');
}

function count(amount: number, noun: string): string {
  return `${amount} ${noun}${amount === 1 ? '' : 's'}`;
}
