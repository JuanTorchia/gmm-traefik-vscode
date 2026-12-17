/**
 * Screenshot capture for the README, run with `npm run demo:capture` under Xvfb.
 * Not part of the test run: index.ts only loads this file when TRAEFIK_DEMO_CAPTURE is set.
 */
import { strict as assert } from 'assert';
import { createHash } from 'crypto';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

const DEMO = process.env.TRAEFIK_DEMO_WORKSPACE ?? path.resolve(__dirname, '../../../../docs/demo');
const OUT = path.resolve(__dirname, '../../../../docs/images/frames');
const signatures: Record<string, string> = {};

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function shot(name: string, details: string[] = []): void {
  fs.mkdirSync(OUT, { recursive: true });
  const doc = vscode.window.activeTextEditor?.document;
  const input = JSON.stringify([doc && path.relative(DEMO, doc.fileName).split(path.sep).join('/'), doc?.getText().replace(/\r\n/g, '\n'), details]);
  execFileSync('import', ['-window', 'root', path.join(OUT, `${name}.png`)]);
  signatures[name] = createHash('sha256').update(input).digest('hex');
}

function find(relative: string, needle: string, offset = 0): vscode.Position {
  const lines = fs.readFileSync(path.join(DEMO, relative), 'utf8').split('\n');
  const line = lines.findIndex((l) => l.includes(needle));
  if (line < 0) throw new Error(`${needle} not found in ${relative}`);
  return new vscode.Position(line, lines[line].indexOf(needle) + offset);
}

async function open(relative: string, position = new vscode.Position(0, 0)): Promise<vscode.TextEditor> {
  const doc = await vscode.workspace.openTextDocument(path.join(DEMO, relative));
  const editor = await vscode.window.showTextDocument(doc, { preview: false });
  editor.selection = new vscode.Selection(position, position);
  editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  return editor;
}

async function type(text: string, frame?: string): Promise<void> {
  for (const ch of text) {
    await vscode.commands.executeCommand('type', { text: ch });
    await sleep(60);
  }
  await vscode.commands.executeCommand('editor.action.triggerSuggest');
  await sleep(1200);
  if (frame) {
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    const list = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', editor.document.uri, editor.selection.active);
    const labels = (list?.items ?? []).filter((item) => item.kind === vscode.CompletionItemKind.Property)
      .map((item) => typeof item.label === 'string' ? item.label : item.label.label);
    shot(frame, labels.sort());
  }
}

async function hover(relative: string, position: vscode.Position, frame: string): Promise<void> {
  const editor = await open(relative, position);
  await sleep(1500);
  await vscode.commands.executeCommand('editor.action.showHover');
  await sleep(2000);
  const hovers = await vscode.commands.executeCommand<vscode.Hover[]>('vscode.executeHoverProvider', editor.document.uri, position);
  const text = (hovers ?? []).flatMap((item) => item.contents.map((part) => typeof part === 'string' ? part : part.value));
  assert.ok(text.length, `Expected hover content for ${frame}`);
  shot(frame, text);
}

suite('demo capture', () => {
  suiteSetup(async () => {
    await vscode.commands.executeCommand('workbench.action.closePanel');
    await sleep(3000);
  });

  suiteTeardown(() => {
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, 'capture.json'), JSON.stringify(signatures));
  });

  // A fresh editor per scene, so no hover or suggestion widget leaks into the next shot.
  setup(() => vscode.commands.executeCommand('workbench.action.closeAllEditors'));

  test('outline', async () => {
    const editor = await open('dynamic/shop.yml', find('dynamic/shop.yml', 'routers:'));
    await vscode.commands.executeCommand('outline.focus');
    await sleep(3000);
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    const symbols = await vscode.commands.executeCommand<vscode.DocumentSymbol[]>('vscode.executeDocumentSymbolProvider', editor.document.uri);
    const router = symbols?.find((symbol) => symbol.name === 'HTTP Routers' && symbol.children.some((child) => child.name === 'shop-api'));
    assert.ok(router, 'The demo outline is missing the shop-api router');
    shot('01-outline', router.children.map((child) => child.name).sort());
  });

  test('diagnostics', async () => {
    const editor = await open('dynamic/broken.yml', find('dynamic/broken.yml', 'PathPrefix', 2));
    await sleep(3000);
    await vscode.commands.executeCommand('workbench.actions.view.problems');
    await sleep(1500);
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    await vscode.commands.executeCommand('editor.action.showHover');
    await sleep(1500);
    const diagnostics = vscode.languages.getDiagnostics(editor.document.uri);
    assert.ok(diagnostics.some((item) => (typeof item.code === 'object' ? item.code.value : item.code) === 'traefik-rule-syntax'),
      'The demo should show the unbalanced router rule diagnostic');
    shot('02-diagnostics', diagnostics.map((item) => item.message).sort());
    await vscode.commands.executeCommand('workbench.action.closePanel');
  });

  test('hover documentation', async () => {
    await hover('dynamic/shop.yml', find('dynamic/shop.yml', 'healthCheck', 3), '03-hover');
  });

  test('completion in file-provider configuration', async () => {
    await open('dynamic/shop.yml', find('dynamic/shop.yml', 'burst: 50', 9));
    await sleep(1000);
    await vscode.commands.executeCommand('type', { text: '\n\n' });
    await vscode.commands.executeCommand('deleteAllLeft');
    shot('04-completion-0');
    await type('    compress:\n');
    await vscode.commands.executeCommand('deleteAllLeft');
    await type('      ', '04-completion-1');
    await type('comp', '04-completion-2');
    await vscode.commands.executeCommand('acceptSelectedSuggestion');
    await sleep(800);
    shot('04-completion-3');
    await vscode.commands.executeCommand('workbench.action.files.revert');
  });

  test('completion in Docker labels', async () => {
    await open('docker-compose.yml', find('docker-compose.yml', 'loadbalancer.server.port: "80"', 30));
    await sleep(1500);
    await vscode.commands.executeCommand('type', { text: '\n' });
    await type('traefik.http.routers.whoami.', '05-labels-1');
    await type('mi', '05-labels-2');
    await vscode.commands.executeCommand('workbench.action.files.revert');
  });

  test('certificate hover and CertView', async () => {
    await hover('dynamic/shop.yml', find('dynamic/shop.yml', 'certs/example.pem', 3), '06-certificate-hover');
    await vscode.commands.executeCommand('cursorMove', { to: 'left' });
    shot('07-certview-lens');
    if (!vscode.extensions.getExtension('gmm.certview')) return;
    const doc = vscode.window.activeTextEditor?.document;
    assert.ok(doc, 'Expected the certificate reference in an editor');
    const lenses = await vscode.commands.executeCommand<vscode.CodeLens[]>('vscode.executeCodeLensProvider', doc.uri);
    assert.ok(lenses?.some((lens) => lens.command?.command === 'traefik.openInCertView'), 'The demo is missing the CertView CodeLens');
    await vscode.commands.executeCommand('traefik.openInCertView', path.join(DEMO, 'certs/example.pem'));
    await sleep(4000);
    shot('08-certview-open', [fs.readFileSync(path.join(DEMO, 'certs/example.pem'), 'utf8').trim()]);
  });
});
