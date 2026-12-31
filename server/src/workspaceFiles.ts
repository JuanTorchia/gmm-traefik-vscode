import * as fs from 'node:fs';
import * as path from 'node:path';

export const MAX_FILES = 4_000;
const MAX_BYTES = 2 * 1024 * 1024;
const SKIP = new Set(['.git', '.idea', '.vscode', 'node_modules', 'vendor', 'dist', 'build', 'out', 'target']);

export interface WorkspaceFile {
  path: string;
  text: string;
}

/** Read matching files below the workspace roots, bounded in count and size and without following symlinks. */
export function readWorkspaceFiles(roots: readonly string[], namePattern: RegExp): WorkspaceFile[] {
  const result: WorkspaceFile[] = [];
  const pending = [...roots];
  let visited = 0;
  while (pending.length > 0 && visited < MAX_FILES) {
    const directory = pending.pop();
    if (!directory) break;
    let entries: fs.Dirent[];
    try { entries = fs.readdirSync(directory, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || SKIP.has(entry.name)) continue;
      const absolute = path.join(directory, entry.name);
      if (entry.isDirectory()) pending.push(absolute);
      else if (entry.isFile() && namePattern.test(entry.name)) {
        visited += 1;
        const text = readWorkspaceFile(absolute);
        if (text !== undefined) result.push({ path: absolute, text });
      }
      if (visited >= MAX_FILES) break;
    }
  }
  return result;
}

export function readWorkspaceFile(file: string): string | undefined {
  let descriptor: number | undefined;
  try {
    descriptor = fs.openSync(file, 'r');
    return fs.fstatSync(descriptor).size <= MAX_BYTES ? fs.readFileSync(descriptor, 'utf8') : undefined;
  } catch {
    return undefined;
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}
