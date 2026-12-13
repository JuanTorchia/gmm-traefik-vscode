import { pathToFileURL } from 'node:url';
import { TextDocument } from 'vscode-languageserver-textdocument';
import { readWorkspaceFiles } from '../workspaceFiles';
import { GatewayDocument, scanGatewayDocument } from './index';

/** Read Gateway API and Service manifests so semantic checks can resolve workspace references. */
export function loadGatewayWorkspace(roots: readonly string[]): GatewayDocument[] {
  const result: GatewayDocument[] = [];
  for (const file of readWorkspaceFiles(roots, /(?:\.ya?ml|\.ya?ml\.tpl|\.tpl)$/i)) {
    if (!/^[ \t]*apiVersion[ \t]*:[ \t]*["']?gateway\.networking\.k8s\.io\/(?:v1|v1beta1)["']?[ \t]*$/m.test(file.text) && !/^[ \t]*kind[ \t]*:[ \t]*["']?Service["']?[ \t]*$/m.test(file.text)) continue;
    const scanned = scanGatewayDocument(TextDocument.create(pathToFileURL(file.path).toString(), 'yaml', 0, file.text));
    if (scanned.resources.length > 0) result.push(scanned);
  }
  return result;
}
