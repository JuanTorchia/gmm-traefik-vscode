import {
  CodeLens,
  CompletionItem,
  createConnection,
  DidChangeConfigurationNotification,
  DocumentSymbol,
  Hover,
  InitializeParams,
  InitializeResult,
  ProposedFeatures,
  TextDocuments,
  TextDocumentSyncKind,
} from 'vscode-languageserver/node';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { analyzeDocument } from './analyzer';
import { certificateHover, certificateLenses } from './certificates';
import { AnalyzedDocument, DEFAULT_SETTINGS } from './model';
import { collectWorkspaceDefinitions, provideCompletions, provideHover, provideSymbols } from './providers';
import { validateDocument } from './validator';

const connection = createConnection(ProposedFeatures.all);
const documents = new TextDocuments<TextDocument>(TextDocument);
const analyzed = new Map<string, AnalyzedDocument>();
let settings = DEFAULT_SETTINGS;
let hasConfiguration = false;
let workspaceRoots: string[] = [];

connection.onInitialize((params: InitializeParams): InitializeResult => {
  hasConfiguration = Boolean(params.capabilities.workspace?.configuration);
  workspaceRoots = (params.workspaceFolders ?? []).map((folder) => uriToPath(folder.uri)).filter((value): value is string => value !== undefined);
  return {
    capabilities: {
      textDocumentSync: TextDocumentSyncKind.Incremental,
      completionProvider: { triggerCharacters: ['.', ':'] },
      hoverProvider: true,
      documentSymbolProvider: true,
      codeLensProvider: { resolveProvider: false },
    },
  };
});

connection.onInitialized(() => {
  if (hasConfiguration) void connection.client.register(DidChangeConfigurationNotification.type, undefined);
  void refreshSettings().then(revalidateAll);
});

connection.onDidChangeConfiguration(() => void refreshSettings().then(revalidateAll));
documents.onDidOpen((event) => refresh(event.document));
documents.onDidChangeContent((event) => refresh(event.document));
documents.onDidClose((event) => {
  analyzed.delete(event.document.uri);
  void connection.sendDiagnostics({ uri: event.document.uri, diagnostics: [] });
  revalidateAll();
});

connection.onCompletion((params): CompletionItem[] => {
  const document = documents.get(params.textDocument.uri);
  const state = analyzed.get(params.textDocument.uri);
  return document && state ? provideCompletions(state, document, params.position, settings) : [];
});

connection.onHover((params): Hover | null => {
  const state = analyzed.get(params.textDocument.uri);
  if (!state) return null;
  return certificateHover(state, params.position, workspaceRoots) ?? provideHover(state, params.position, settings) ?? null;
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
  analyzed.set(document.uri, analyzeDocument(document));
  revalidateAll();
}

function revalidateAll(): void {
  const definitions = collectWorkspaceDefinitions(analyzed.values());
  for (const state of analyzed.values()) {
    void connection.sendDiagnostics({ uri: state.uri, diagnostics: validateDocument(state, settings, definitions, workspaceRoots) });
  }
}

async function refreshSettings(): Promise<void> {
  if (!hasConfiguration) { settings = DEFAULT_SETTINGS; return; }
  const raw = await connection.workspace.getConfiguration('traefik') as Partial<{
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
    certViewCodeLens: raw.certView?.codeLens ?? true,
  };
}

function uriToPath(uri: string): string | undefined {
  try { return decodeURIComponent(new URL(uri).pathname); } catch { return undefined; }
}

documents.listen(connection);
connection.listen();
