#!/usr/bin/env node
import * as fs from 'node:fs';
import * as path from 'node:path';
import { DEFAULT_SETTINGS } from './model';

const USAGE = 'Usage: traefik-language-server --stdio | --version | --help';
const args = process.argv.slice(2);

if (args.includes('--version')) {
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
