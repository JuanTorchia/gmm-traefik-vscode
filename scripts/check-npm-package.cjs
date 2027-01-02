// Packs npm/out, installs the tarball in an empty directory and runs a real LSP session against the installed command.
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createProtocolConnection, StreamMessageReader, StreamMessageWriter } = require('vscode-languageserver/node');

const root = path.resolve(__dirname, '..');
const { version } = require('../package.json');
const windows = process.platform === 'win32';
const temp = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'traefik-language-server-'));
const npm = (...args) => execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd: temp, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] });
const bin = path.join('node_modules', '.bin', `traefik-language-server${windows ? '.cmd' : ''}`);
const run = (argument) => spawn(windows ? bin : path.join(temp, bin), [argument], { cwd: temp, shell: windows, stdio: ['pipe', 'pipe', 'inherit'] });

// `configuration` is what the client answers for the `traefik` section; editors answer null when nothing is configured.
async function session(sample, configuration) {
  const workspace = fs.mkdtempSync(path.join(temp, 'workspace-'));
  const file = path.join(workspace, path.basename(sample));
  fs.copyFileSync(path.join(root, sample), file);
  const uri = pathToFileURL(file).href;
  const server = run('--stdio');
  const exited = new Promise((resolve) => server.once('exit', resolve));
  const connection = createProtocolConnection(new StreamMessageReader(server.stdout), new StreamMessageWriter(server.stdin));
  connection.onRequest('workspace/configuration', () => [configuration]);
  connection.onRequest('client/registerCapability', () => null);
  const diagnostics = new Promise((resolve) => connection.onNotification('textDocument/publishDiagnostics', (params) => {
    if (params.uri === uri && params.diagnostics.length > 0) resolve(params.diagnostics);
  }));
  let opened;
  connection.onRequest('window/showDocument', (params) => { opened = params; return { success: true }; });
  connection.listen();

  const { capabilities } = await connection.sendRequest('initialize', {
    processId: process.pid,
    rootUri: pathToFileURL(workspace).href,
    capabilities: { workspace: { configuration: true }, window: { showDocument: { support: true } } },
  });
  assert.ok(capabilities.completionProvider && capabilities.hoverProvider && capabilities.documentSymbolProvider);
  await connection.sendNotification('initialized', {});
  await connection.sendNotification('textDocument/didOpen', {
    textDocument: { uri, languageId: 'yaml', version: 1, text: fs.readFileSync(file, 'utf8') },
  });
  const found = await diagnostics;
  const symbols = await connection.sendRequest('textDocument/documentSymbol', { textDocument: { uri } });
  const actions = await connection.sendRequest('textDocument/codeAction', { textDocument: { uri }, range: found[0].range, context: { diagnostics: [found[0]] } });
  const report = actions.find((action) => action.command?.command === 'traefik.reportFalsePositive');
  await connection.sendRequest('workspace/executeCommand', report.command);
  await connection.sendRequest('shutdown');
  await connection.sendNotification('exit');
  assert.equal(await exited, 0);
  connection.dispose();
  return { codes: found.map((item) => item.code), symbols, reported: found[0].code, opened };
}

async function main() {
  const [{ filename, files }] = JSON.parse(npm('pack', path.join(root, 'npm/out'), '--json'));
  assert.deepEqual(files.map((file) => file.path).sort(), ['LICENSE', 'README.md', 'THIRD_PARTY_NOTICES', 'bin/traefik-language-server.js', 'package.json']);
  fs.writeFileSync(path.join(temp, 'package.json'), '{"private":true}');
  npm('install', `./${filename}`, '--no-audit', '--no-fund');

  await Promise.all([null, { version: '2.11' }].map(async (configuration) => {
    const { codes, symbols, reported, opened } = await session('examples/dynamic/routes.yml', configuration);
    console.log(`examples/dynamic/routes.yml with ${JSON.stringify(configuration)}: ${codes.join(', ')}`);
    assert.deepEqual(codes.sort(), ['traefik-undefined-middleware', 'traefik-undefined-service']);
    assert.ok(symbols.length > 0);
    assert.equal(opened.external, true);
    assert.deepEqual(Object.fromEntries(new URL(opened.uri).searchParams), {
      template: 'false_positive.yml',
      title: `False positive: ${reported}`,
      rule: reported,
      'extension-version': version,
      'traefik-version': configuration?.version ?? '3.8',
    });
  }));
}

const timeout = setTimeout(() => { console.error('Timed out waiting for the language server.'); process.exit(1); }, 90_000);
main().then(() => {
  fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 });
  clearTimeout(timeout);
}, (error) => { console.error(error); process.exit(1); });
