import {
  CodeAction,
  CodeActionKind,
  CodeLens,
  CompletionItem,
  createConnection,
  DidChangeConfigurationNotification,
  DidChangeWatchedFilesNotification,
  DocumentSymbol,
  FileChangeType,
  Hover,
  InitializeParams,
  InitializeResult,
  ProposedFeatures,
  TextDocuments,
  TextDocumentSyncKind,
} from 'vscode-languageserver/node';
import { fileURLToPath } from 'node:url';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { analyzeDocument } from './analyzer';
import { certificateHover, certificateLenses } from './certificates';
import { REPORT_COMMAND, reportActions, reportUrl } from './falsePositive';
import { AnalyzedDocument, DEFAULT_SETTINGS } from './model';
import { collectWorkspaceDefinitions, provideCodeActions, provideCompletions, provideHover, provideSymbols } from './providers';
import { validateDocument } from './validator';
import { GatewayDocument, isGatewayYaml, provideGatewayCompletions, provideGatewayHover, scanGatewayDocument, validateGatewayDocument } from './gateway';
import { loadGatewayWorkspace } from './gateway/workspace';
import { loadDynamicWorkspace, reloadDynamicFile } from './workspaceIndex';

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments<TextDocument>(TextDocument);
const analyzed = new Map<string, AnalyzedDocument>();
const gatewayDocuments = new Map<string, GatewayDocument>();
// Dynamic configuration files on disk, so a file-provider directory resolves references across files that are not open.
const dynamicIndex = new Map<string, AnalyzedDocument>();
let settings = DEFAULT_SETTINGS;
let hasConfiguration = false;
let canRegisterConfiguration = false;
let canWatchFiles = false;
let canOpenLinks = false;
let workspaceRoots: string[] = [];

connection.onInitialize((params: InitializeParams): InitializeResult => {
  hasConfiguration = Boolean(params.capabilities.workspace?.configuration);
  canRegisterConfiguration = Boolean(params.capabilities.workspace?.didChangeConfiguration?.dynamicRegistration);
  canWatchFiles = Boolean(params.capabilities.workspace?.didChangeWatchedFiles?.dynamicRegistration);
  canOpenLinks = Boolean(params.capabilities.window?.showDocument?.support);
  const rootUris = params.workspaceFolders?.map((folder) => folder.uri) ?? (params.rootUri ? [params.rootUri] : []);
  workspaceRoots = rootUris.map(uriToPath).filter((value): value is string => value !== undefined);
  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      completionProvider: { triggerCharacters: ['.', ':'] },
      hoverProvider: true,
      documentSymbolProvider: true,
      codeLensProvider: { resolveProvider: false },
      codeActionProvider: { codeActionKinds: [CodeActionKind.QuickFix] },
      executeCommandProvider: canOpenLinks ? { commands: [REPORT_COMMAND] } : undefined,
    },
  };
});

connection.onInitialized(() => {
  if (canRegisterConfiguration) void connection.client.register(DidChangeConfigurationNotification.type, undefined);
  if (canWatchFiles) void connection.client.register(DidChangeWatchedFilesNotification.type, { watchers: [{ globPattern: '**/*.{yml,yaml,toml}' }] });
  for (const document of loadDynamicWorkspace(workspaceRoots)) dynamicIndex.set(fileKey(document.uri), document);
  for (const gateway of loadGatewayWorkspace(workspaceRoots)) gatewayDocuments.set(gateway.uri, gateway);
  void refreshSettings().then(revalidateAll);
});

connection.onDidChangeConfiguration(() => void refreshSettings().then(revalidateAll));
documents.onDidOpen((event) => refresh(event.document));
documents.onDidChangeContent((event) => refresh(event.document));
documents.onDidClose((event) => {
  analyzed.delete(event.document.uri);
  gatewayDocuments.delete(event.document.uri);
  reindex(event.document.uri);
  void connection.sendDiagnostics({ uri: event.document.uri, diagnostics: [] });
  revalidateAll();
});

connection.onDidChangeWatchedFiles((params) => {
  for (const change of params.changes) {
    if (change.type === FileChangeType.Deleted) dynamicIndex.delete(fileKey(change.uri));
    else reindex(change.uri);
  }
  revalidateAll();
});

connection.onCompletion((params): CompletionItem[] => {
  const document = documents.get(params.textDocument.uri);
  const gateway = gatewayDocuments.get(params.textDocument.uri);
  if (document && gateway) return settings.completion ? provideGatewayCompletions(gateway, document, params.position) : [];
  const state = analyzed.get(params.textDocument.uri);
  return document && state ? provideCompletions(state, document, params.position, settings) : [];
});

connection.onHover((params): Hover | null => {
  const document = documents.get(params.textDocument.uri);
  const gateway = gatewayDocuments.get(params.textDocument.uri);
  if (document && gateway) return provideGatewayHover(gateway, document, params.position);
  const state = analyzed.get(params.textDocument.uri);
  if (!state) return null;
  return certificateHover(state, params.position, workspaceRoots) ?? provideHover(state, params.position, settings) ?? null;
});

connection.onCodeAction((params): CodeAction[] => {
  const document = documents.get(params.textDocument.uri);
  const state = analyzed.get(params.textDocument.uri);
  if (!document || !settings.validate) return [];
  return [
    ...(state ? provideCodeActions(state, document, params.range, params.context.diagnostics) : []),
    ...(canOpenLinks ? reportActions(params.context) : []),
  ];
});

connection.onExecuteCommand(async ({ command, arguments: [rule] = [] }) => {
  const uri = command === REPORT_COMMAND ? reportUrl(rule, settings) : undefined;
  if (uri) await connection.window.showDocument({ uri, external: true });
});

connection.onDocumentSymbol((params): DocumentSymbol[] => {
  const state = analyzed.get(params.textDocument.uri);
  return state ? provideSymbols(state) : [];
});

connection.onCodeLens((params): CodeLens[] => {
  const state = analyzed.get(params.textDocument.uri);
  return state && settings.certViewCodeLens ? certificateLenses(state, workspaceRoots) : [];
});

function refresh(document: TextDocument): void {
  if (isGatewayYaml(document.getText())) {
    analyzed.delete(document.uri);
    gatewayDocuments.set(document.uri, scanGatewayDocument(document));
  } else {
    gatewayDocuments.delete(document.uri);
    analyzed.set(document.uri, analyzeDocument(document));
  }
  revalidateAll();
}

function revalidateAll(): void {
  const open = new Set([...analyzed.keys()].map(fileKey));
  const closed = [...dynamicIndex.entries()].filter(([key]) => !open.has(key)).map(([, document]) => document);
  const definitions = collectWorkspaceDefinitions([...analyzed.values(), ...closed]);
  for (const state of analyzed.values()) {
    void connection.sendDiagnostics({ uri: state.uri, diagnostics: validateDocument(state, settings, definitions, workspaceRoots) });
  }
  for (const state of gatewayDocuments.values()) {
    if (documents.get(state.uri)) void connection.sendDiagnostics({ uri: state.uri, diagnostics: settings.validate ? validateGatewayDocument(state, gatewayDocuments.values()) : [] });
  }
}

async function refreshSettings(): Promise<void> {
  if (!hasConfiguration) { settings = DEFAULT_SETTINGS; return; }
  // Clients answer null when the user configured nothing for this section.
  const raw = (await connection.workspace.getConfiguration('traefik') ?? {}) as Partial<{
    version: string;
    validate: { enable?: boolean };
    completion: { enable?: boolean };
    tls: { lint?: { enable?: boolean } };
    security: { lint?: { enable?: boolean } };
    certificates: { diagnostics?: boolean; expiryWarningDays?: number };
    certView: { codeLens?: boolean };
  }>;
  settings = {
    version: raw.version === '2.11' ? '2.11' : '3.8',
    validate: raw.validate?.enable ?? true,
    completion: raw.completion?.enable ?? true,
    tlsLint: raw.tls?.lint?.enable ?? true,
    securityLint: raw.security?.lint?.enable ?? true,
    certificateDiagnostics: raw.certificates?.diagnostics ?? true,
    expiryWarningDays: raw.certificates?.expiryWarningDays ?? 30,
    certViewCodeLens: raw.certView?.codeLens ?? DEFAULT_SETTINGS.certViewCodeLens,
  };
}

function reindex(uri: string): void {
  const file = uriToPath(uri);
  if (file === undefined) return;
  const document = reloadDynamicFile(file);
  if (document) dynamicIndex.set(fileKey(uri), document);
  else dynamicIndex.delete(fileKey(uri));
}

// Clients encode file URIs differently (VS Code writes `file:///c%3A/...`), so the index is keyed by path.
function fileKey(uri: string): string {
  const file = uriToPath(uri) ?? uri;
  return process.platform === 'win32' ? file.toLowerCase() : file;
}

function uriToPath(uri: string): string | undefined {
  try { return fileURLToPath(uri); } catch { return undefined; }
}

documents.listen(connection);
connection.listen();
