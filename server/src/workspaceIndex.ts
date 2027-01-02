import { pathToFileURL } from 'node:url';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { analyzeDocument } from './analyzer';
import { AnalyzedDocument } from './model';
import { readWorkspaceFile, readWorkspaceFiles } from './workspaceFiles';

const DYNAMIC_FILE = /\.(?:ya?ml|toml)$/i;

/** Index file-provider dynamic configuration so references resolve across files that are not open. */
export function loadDynamicWorkspace(roots: readonly string[]): AnalyzedDocument[] {
  return readWorkspaceFiles(roots, DYNAMIC_FILE).flatMap((file) => analyzeDynamicFile(file.path, file.text) ?? []);
}

/** Re-read one file from disk, e.g. after its editor closes or it changes outside the editor. */
export function reloadDynamicFile(file: string): AnalyzedDocument | undefined {
  if (!DYNAMIC_FILE.test(file)) return undefined;
  const text = readWorkspaceFile(file);
  return text === undefined ? undefined : analyzeDynamicFile(file, text);
}

function analyzeDynamicFile(file: string, text: string): AnalyzedDocument | undefined {
  const document = TextDocument.create(pathToFileURL(file).toString(), file.toLowerCase().endsWith('.toml') ? 'toml' : 'yaml', 0, text);
  const analyzed = analyzeDocument(document);
  if (analyzed.kind === 'dynamic') return analyzed;
  // Other files only tell which rule syntax their Traefik applies to the routers of the workspace, and which TCP routers have TLS.
  const resources = analyzed.kind === 'compose' ? analyzed.resources.filter((resource) => resource.protocol === 'tcp' && resource.type === 'routers') : [];
  return analyzed.defaultsToRuleSyntaxV2 || resources.length > 0 ? { ...analyzed, resources, entryPoints: new Set(), certificateResolvers: new Set() } : undefined;
}
