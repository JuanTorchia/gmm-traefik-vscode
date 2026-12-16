import * as path from 'node:path';
import { commands, ExtensionContext, Uri, window, workspace } from 'vscode';
import { LanguageClient, LanguageClientOptions, ServerOptions, TransportKind } from 'vscode-languageclient/node';
import { COMMUNITY_COMMAND, createRatingPrompt, showCommunityLinks } from './community';

const CERTVIEW_COMMAND = 'traefik.openInCertView';
const COMPOSE_FILE = /^(?:(?:docker-)?compose[^/]*|(?:docker-)?stack(?:[._-][^/]*)?|[^/]+\.(?:docker-)?stack)\.ya?ml$/;
const COMPOSE_LABELS_SECTION = /^\s*labels\s*:/m;
const TRAEFIK_LABEL_LINE = /^\s*(?:-\s*)?["']?traefik\./im;
const KUBERNETES_API_VERSION = /^\s*apiVersion\s*:/m;
const YAML_DOCUMENT_BOUNDARY = /^(?:---|\.\.\.)(?:[ \t]+#[^\r\n]*)?[ \t]*\r?$/m;
const GATEWAY_API_VERSION = /^[ \t]*apiVersion[ \t]*:[ \t]*(?:"gateway\.networking\.k8s\.io\/(?:v1|v1beta1)"|'gateway\.networking\.k8s\.io\/(?:v1|v1beta1)'|gateway\.networking\.k8s\.io\/(?:v1|v1beta1))(?:[ \t]+#[^\r\n]*)?[ \t]*\r?$/m;
const GATEWAY_KIND = /^[ \t]*kind[ \t]*:[ \t]*(?:"(?:GatewayClass|Gateway|HTTPRoute|GRPCRoute|TLSRoute|ReferenceGrant|BackendTLSPolicy)"|'(?:GatewayClass|Gateway|HTTPRoute|GRPCRoute|TLSRoute|ReferenceGrant|BackendTLSPolicy)'|(?:GatewayClass|Gateway|HTTPRoute|GRPCRoute|TLSRoute|ReferenceGrant|BackendTLSPolicy))(?:[ \t]+#[^\r\n]*)?[ \t]*\r?$/m;
let client: LanguageClient | undefined;
let starting: Promise<void> | undefined;

export function activate(context: ExtensionContext): void {
  const ensureStarted = (): Promise<void> => {
    if (client?.isRunning()) return Promise.resolve();
    if (starting) return starting;
    client ??= createClient(context);
    starting = client.start().then(() => undefined).finally(() => { starting = undefined; });
    return starting;
  };

  context.subscriptions.push(
    commands.registerCommand('traefik.restartServer', async () => {
      if (client?.isRunning()) await client.restart();
      else await ensureStarted();
    }),
    commands.registerCommand(CERTVIEW_COMMAND, async (raw: string) => {
      const uri = Uri.file(raw);
      const certView = await import('vscode').then((vscode) => vscode.extensions.getExtension('gmm.certview'));
      if (!certView) {
        const choice = await window.showInformationMessage('CertView is required to inspect this certificate.', 'Install CertView');
        if (choice) await commands.executeCommand('workbench.extensions.installExtension', 'gmm.certview');
        return;
      }
      if (!certView.isActive) await certView.activate();
      await commands.executeCommand('certview.openCertificate', uri);
    }),
    commands.registerCommand(COMMUNITY_COMMAND, showCommunityLinks)
  );

  const onValidatedFile = createRatingPrompt(context);
  const consider = (name: string, text: string): void => {
    if (isTraefikDocument(name, text)) ensureStarted().then(onValidatedFile, () => undefined);
  };
  if (window.activeTextEditor) consider(window.activeTextEditor.document.fileName, window.activeTextEditor.document.getText());
  context.subscriptions.push(workspace.onDidOpenTextDocument((doc) => consider(doc.fileName, doc.getText())));
  void workspace.findFiles(
    '**/{traefik.yml,traefik.yaml,traefik.toml,docker-compose*.yml,docker-compose*.yaml,compose*.yml,compose*.yaml,docker-stack*.yml,docker-stack*.yaml,stack*.yml,stack*.yaml,*.stack.yml,*.stack.yaml,*.docker-stack.yml,*.docker-stack.yaml}',
    '**/node_modules/**',
    1,
  ).then((files) => { if (files.length > 0) void ensureStarted(); });
}

export function deactivate(): PromiseLike<void> | undefined {
  return client?.stop();
}

export function isTraefikDocument(fileName: string, text: string): boolean {
  const base = path.basename(fileName).toLowerCase();
  if (/^traefik\.(?:ya?ml|toml)$/.test(base)) return true;
  if (COMPOSE_FILE.test(base) && !KUBERNETES_API_VERSION.test(text) && COMPOSE_LABELS_SECTION.test(text) && TRAEFIK_LABEL_LINE.test(text)) return true;
  if (/^[ \t]*apiVersion[ \t]*:[ \t]*traefik\.io\/[^ \t#]+[ \t]*$/m.test(text) && /^[ \t]*kind[ \t]*:[ \t]*(?:IngressRoute|Middleware|IngressRouteTCP|MiddlewareTCP)[ \t]*$/m.test(text)) return true;
  if (text.split(YAML_DOCUMENT_BOUNDARY).some((doc) => GATEWAY_API_VERSION.test(doc) && GATEWAY_KIND.test(doc))) return true;
  return /^(?:http|tcp|udp|tls):\s*$/m.test(text) && /^\s+(?:routers|services|middlewares|serversTransports|certificates|options):\s*$/m.test(text);
}

function createClient(context: ExtensionContext): LanguageClient {
  const serverModule = context.asAbsolutePath(path.join('server', 'out', 'server.js'));
  const serverOptions: ServerOptions = {
    run: { module: serverModule, transport: TransportKind.ipc },
    debug: { module: serverModule, transport: TransportKind.ipc, options: { execArgv: ['--nolazy', '--inspect=6012'] } },
  };
  const clientOptions: LanguageClientOptions = {
    documentSelector: [
      { scheme: 'file', pattern: '**/traefik.yml' }, { scheme: 'file', pattern: '**/traefik.yaml' },
      { scheme: 'file', pattern: '**/traefik.toml' },
      { scheme: 'file', pattern: '**/docker-compose*.yml' }, { scheme: 'file', pattern: '**/docker-compose*.yaml' },
      { scheme: 'file', pattern: '**/compose*.yml' }, { scheme: 'file', pattern: '**/compose*.yaml' },
      { scheme: 'file', pattern: '**/docker-stack*.yml' }, { scheme: 'file', pattern: '**/docker-stack*.yaml' },
      { scheme: 'file', pattern: '**/stack*.yml' }, { scheme: 'file', pattern: '**/stack*.yaml' },
      { scheme: 'file', pattern: '**/*.stack.yml' }, { scheme: 'file', pattern: '**/*.stack.yaml' },
      { scheme: 'file', pattern: '**/*.docker-stack.yml' }, { scheme: 'file', pattern: '**/*.docker-stack.yaml' },
      { scheme: 'file', language: 'yaml' }, { scheme: 'untitled', language: 'yaml' },
      { scheme: 'file', language: 'helm' }, { scheme: 'untitled', language: 'helm' },
      { scheme: 'file', language: 'toml' }, { scheme: 'untitled', language: 'toml' },
    ],
    outputChannelName: 'Traefik Config (GMM)',
    traceOutputChannel: window.createOutputChannel('Traefik Config (GMM) (Trace)', { log: true }),
    markdown: { isTrusted: { enabledCommands: [CERTVIEW_COMMAND] } },
    middleware: {
      provideCodeLenses: async (document, token, next) => {
        const lenses = await next(document, token);
        if (await import('vscode').then((vscode) => vscode.extensions.getExtension('gmm.certview'))) return lenses;
        return lenses?.filter((lens) => lens.command?.command !== CERTVIEW_COMMAND);
      },
    },
  };
  return new LanguageClient('traefik', 'Traefik Language Server', serverOptions, clientOptions);
}
