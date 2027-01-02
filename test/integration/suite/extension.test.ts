import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';

const FIXTURES = path.resolve(__dirname, '../../../fixtures');
const EXAMPLES = path.resolve(__dirname, '../../../../examples');
const EXTENSION_ID = 'gmm.gmm-traefik-vscode';

async function open(relative: string): Promise<vscode.TextDocument> {
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(FIXTURES, relative)));
  await vscode.window.showTextDocument(doc);
  return doc;
}

async function openExample(relative: string): Promise<vscode.TextDocument> {
  if (!vscode.workspace.workspaceFolders?.some((folder) => folder.uri.fsPath === EXAMPLES)) {
    const added = vscode.workspace.updateWorkspaceFolders(vscode.workspace.workspaceFolders?.length ?? 0, 0, { uri: vscode.Uri.file(EXAMPLES), name: 'documented-examples' });
    assert.ok(added, 'could not add examples as a workspace folder');
    await waitFor(
      () => vscode.workspace.workspaceFolders,
      (folders) => Boolean(folders?.some((folder) => folder.uri.fsPath === EXAMPLES))
    );
  }
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(EXAMPLES, relative)));
  await vscode.window.showTextDocument(doc);
  return doc;
}

function expectedDiagnostics(text: string): string[] {
  return [...text.matchAll(/# EXPECT:\s*([^\n]+)/g)]
    .flatMap((match) => match[1].trim().split(/\s+/))
    .sort();
}

async function waitFor<T>(probe: () => T | PromiseLike<T>, done: (value: T) => boolean, timeoutMs = 20000): Promise<T> {
  const start = Date.now();
  let value = await probe();
  while (!done(value) && Date.now() - start < timeoutMs) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    value = await probe();
  }
  return value;
}

suite('traefik extension', () => {
  suiteTeardown(() => vscode.commands.executeCommand('workbench.action.closeAllEditors'));

  test('starts the language server for Traefik files and lists routers', async () => {
    assert.ok(vscode.extensions.getExtension(EXTENSION_ID), 'extension not found');
    const doc = await open('official-file.yml');
    const symbols = await waitFor(
      () => vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', doc.uri),
      (value) => Array.isArray(value) && value.length > 0
    );
    const names = JSON.stringify(symbols?.map((s) => [s.name, s.children.map((c) => c.name)]));
    assert.match(names, /app/);
  });

  test('reports no diagnostics on a valid file and none on ordinary YAML', async () => {
    const valid = await open('official-file.yml');
    const plain = await open('non-traefik.yml');
    await new Promise((resolve) => setTimeout(resolve, 3000));
    assert.deepStrictEqual(vscode.languages.getDiagnostics(valid.uri).map((d) => d.message), []);
    assert.deepStrictEqual(vscode.languages.getDiagnostics(plain.uri), []);
  });

  test('resolves references to services and middlewares in file-provider files that are not open', async () => {
    const routers = await open('file-provider-directory/routers.yml');
    await waitFor(
      () => vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', routers.uri),
      (value) => Array.isArray(value) && value.length > 0
    );
    await new Promise((resolve) => setTimeout(resolve, 3000));
    assert.deepStrictEqual(vscode.languages.getDiagnostics(routers.uri).map((d) => d.message), []);
  });

  test('offers hover documentation for Traefik keys', async () => {
    const doc = await open('official-file.yml');
    const line = doc.getText().split('\n').findIndex((l) => l.includes('entryPoints:'));
    const hovers = await waitFor(
      () => vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', doc.uri, new vscode.Position(line, 8)),
      (value) => Array.isArray(value) && value.length > 0
    );
    assert.ok(hovers && hovers.length > 0, 'no hover');
  });

  test('replaces the single quotes of a rule with a quick fix', async () => {
    const doc = await vscode.workspace.openTextDocument({
      language: 'yaml',
      content: "http:\n  routers:\n    app:\n      rule: Host('example.com')\n      service: app@docker\n",
    });
    await vscode.window.showTextDocument(doc);
    const [diagnostic] = await waitFor(() => vscode.languages.getDiagnostics(doc.uri), (items) => items.length > 0);
    assert.strictEqual(diagnostic?.code, 'traefik-rule-syntax');
    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>('vscode.executeCodeActionProvider', doc.uri, diagnostic.range, vscode.CodeActionKind.QuickFix.value);
    const fix = actions.find((action) => action.title === 'Replace single quotes with backticks');
    // VS Code can append actions of its own.
    assert.deepStrictEqual(actions.slice(0, 2).map(({ title, isPreferred }) => [title, Boolean(isPreferred)]), [
      ['Replace single quotes with backticks', true],
      ['Report false positive (traefik-rule-syntax)', false],
    ]);
    assert.ok(fix?.edit && await vscode.workspace.applyEdit(fix.edit), 'no quick fix');
    assert.match(doc.getText(), /rule: Host\(`example\.com`\)\n/);
    assert.deepStrictEqual(await waitFor(() => vscode.languages.getDiagnostics(doc.uri), (items) => items.length === 0), []);
  });

  test('validates and completes Gateway API YAML', async () => {
    const broken = await vscode.workspace.openTextDocument({
      language: 'yaml',
      content: 'apiVersion: gateway.networking.k8s.io/v1 # version\nkind: Gateway # entry\nmetadata:\n  name: edge\nspec:\n  gatewayClassName: example\n  listeners:\n    - name: https\n      protocol: HTTPS\n      port: 443\n',
    });
    await vscode.window.showTextDocument(broken);
    const diagnostics = await waitFor(
      () => vscode.languages.getDiagnostics(broken.uri),
      (items) => items.some((item) => String(item.code) === 'gateway-tls-certificate-required')
    );
    assert.ok(diagnostics.some((item) => String(item.code) === 'gateway-tls-certificate-required'));
    const actions = await vscode.commands.executeCommand<vscode.CodeAction[]>('vscode.executeCodeActionProvider', broken.uri, diagnostics[0].range, vscode.CodeActionKind.QuickFix.value);
    assert.ok(actions.some((action) => action.title === 'Report false positive (gateway-tls-certificate-required)'));

    const partial = await vscode.workspace.openTextDocument({
      language: 'yaml',
      content: 'apiVersion: "gateway.networking.k8s.io/v1" # version\nkind: "HTTPRoute" # route\nmetadata:\n  name: route\nspec:\n  ',
    });
    await vscode.window.showTextDocument(partial);
    const completions = await waitFor(
      () => vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', partial.uri, new vscode.Position(5, 2)),
      (list) => list.items.some((item) => item.label === 'rules')
    );
    assert.ok(completions.items.some((item) => item.label === 'parentRefs'));
  });

  for (const relative of [
    'static/traefik.yml',
    'gateway-provider/traefik.yml',
    'gateway-provider/traefik.toml',
    'dynamic/routes.yml',
    'dynamic/rules.yml',
    'dynamic/rejected.yml',
    'kubernetes/ingressroute-errors.yml',
    'compose/docker-compose.yml',
    'compose/compose.blue-green.yml',
    'compose/compose.flags.yml',
    'compose/compose.security.yml',
    'kubernetes/ingressroute.yml',
    'gateway-api/gateway.yml',
    'certificates/routes.yml',
  ]) {
    test(`opens documented example ${relative} and reports its declared diagnostics`, async () => {
      const doc = await openExample(relative);
      const expected = expectedDiagnostics(doc.getText());
      const diagnostics = await waitFor(
        () => vscode.languages.getDiagnostics(doc.uri),
        (items) => expected.every((code) => items.some((item) => String(item.code) === code)),
        30000
      );
      assert.deepStrictEqual(diagnostics.map((item) => String(item.code)).sort(), expected);
    });
  }
});
