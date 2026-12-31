#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';
import { parseArgs } from 'node:util';
import { DEFAULT_SETTINGS, ServerSettings } from './model';

const USAGE = `Usage: traefik-language-server --stdio | --version | --help
       traefik-language-server check [--traefik-version 2.11|3.8] [path...]

check reports the problems of the given files and directories, or of the current directory.
It exits with 1 when it finds errors, and with 2 when it cannot run.`;
const VERSIONS: readonly string[] = ['2.11', '3.8'] satisfies ServerSettings['version'][];
const args = process.argv.slice(2);

if (args[0] === 'check') {
  runCheck(args.slice(1)).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 2;
  });
} else if (args.includes('--version')) {
  const manifest = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')) as { version: string };
  console.log(manifest.version);
} else if (args.includes('--help')) {
  console.log(USAGE);
} else if (args.includes('--stdio')) {
  // The CertView lens runs a command that only the VS Code extension provides.
  DEFAULT_SETTINGS.certViewCodeLens = false;
  void import('./server.js');
} else {
  console.error(USAGE);
  process.exitCode = 1;
}

async function runCheck(checkArgs: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: checkArgs,
    allowPositionals: true,
    options: { 'traefik-version': { type: 'string', default: DEFAULT_SETTINGS.version }, help: { type: 'boolean' } },
  });
  if (values.help) {
    console.log(USAGE);
    return;
  }
  const version = values['traefik-version'];
  if (!VERSIONS.includes(version)) throw new Error(`Unknown Traefik version “${version}”. Use ${VERSIONS.join(' or ')}.`);
  const { checkPaths } = await import('./check.js');
  const { lines, hasErrors } = checkPaths(positionals.length > 0 ? positionals : ['.'], process.cwd(), { ...DEFAULT_SETTINGS, version: version as ServerSettings['version'] });
  console.log(lines.join('\n'));
  if (hasErrors) process.exitCode = 1;
}
