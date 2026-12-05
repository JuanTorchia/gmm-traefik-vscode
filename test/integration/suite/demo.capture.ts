/**
 * Screenshot capture for the README, run with `npm run demo:capture` under Xvfb.
 * Not part of the test run: index.ts only loads this file when TRAEFIK_DEMO_CAPTURE is set.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

const DEMO = process.env.TRAEFIK_DEMO_WORKSPACE ?? path.resolve(__dirname, '../../../../docs/demo');
const OUT = path.resolve(__dirname, '../../../../docs/images/frames');

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function shot(name: string): void {
  fs.mkdirSync(OUT, { recursive: true });
  execFileSync('import', ['-window', 'root', path.join(OUT, `${name}.png`)]);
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
  if (frame) shot(frame);
}

async function hover(relative: string, position: vscode.Position, frame: string): Promise<void> {
  await open(relative, position);
  await sleep(1500);
  await vscode.commands.executeCommand('editor.action.showHover');
  await sleep(2000);
  shot(frame);
}

suite('demo capture', () => {
  suiteSetup(async () => {
    await vscode.commands.executeCommand('workbench.action.closePanel');
    await sleep(3000);
  });

  // A fresh editor per scene, so no hover or suggestion widget leaks into the next shot.
  setup(() => vscode.commands.executeCommand('workbench.action.closeAllEditors'));

  test('outline', async () => {
    await open('dynamic/shop.yml', find('dynamic/shop.yml', 'routers:'));
    await vscode.commands.executeCommand('outline.focus');
    await sleep(3000);
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    shot('01-outline');
  });

  test('diagnostics', async () => {
    await open('dynamic/broken.yml', find('dynamic/broken.yml', 'PathPrefix', 2));
    await sleep(3000);
    await vscode.commands.executeCommand('workbench.actions.view.problems');
    await sleep(1500);
    await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup');
    await vscode.commands.executeCommand('editor.action.showHover');
    await sleep(1500);
    shot('02-diagnostics');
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
    await vscode.commands.executeCommand('traefik.openInCertView', path.join(DEMO, 'certs/example.pem'));
    await sleep(4000);
    shot('08-certview-open');
  });
});
