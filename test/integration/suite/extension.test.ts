import * as assert from 'assert';
import * as path from 'path';
import * as vscode from 'vscode';

const FIXTURES = path.resolve(__dirname, '../../../fixtures');
const EXTENSION_ID = 'gmm.gmm-traefik-vscode';

async function open(relative: string): Promise<vscode.TextDocument> {
  const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(path.join(FIXTURES, relative)));
  await vscode.window.showTextDocument(doc);
  return doc;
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

  test('offers hover documentation for Traefik keys', async () => {
    const doc = await open('official-file.yml');
    const line = doc.getText().split('\n').findIndex((l) => l.includes('entryPoints:'));
    const hovers = await waitFor(
      () => vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', doc.uri, new vscode.Position(line, 8)),
      (value) => Array.isArray(value) && value.length > 0
    );
    assert.ok(hovers && hovers.length > 0, 'no hover');
  });

  test('validates and completes Gateway API YAML', async () => {
    const broken = await vscode.workspace.openTextDocument({
      language: 'yaml',
      content: 'apiVersion: gateway.networking.k8s.io/v1\nkind: Gateway\nmetadata:\n  name: edge\nspec:\n  gatewayClassName: example\n  listeners:\n    - name: https\n      protocol: HTTPS\n      port: 443\n',
    });
    await vscode.window.showTextDocument(broken);
    const diagnostics = await waitFor(
      () => vscode.languages.getDiagnostics(broken.uri),
      (items) => items.some((item) => String(item.code) === 'gateway-tls-certificate-required')
    );
    assert.ok(diagnostics.some((item) => String(item.code) === 'gateway-tls-certificate-required'));

    const partial = await vscode.workspace.openTextDocument({
      language: 'yaml',
      content: 'apiVersion: gateway.networking.k8s.io/v1\nkind: HTTPRoute\nmetadata:\n  name: route\nspec:\n  ',
    });
    await vscode.window.showTextDocument(partial);
    const completions = await waitFor(
      () => vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', partial.uri, new vscode.Position(5, 2)),
      (list) => list.items.some((item) => item.label === 'rules')
    );
    assert.ok(completions.items.some((item) => item.label === 'parentRefs'));
  });
});
