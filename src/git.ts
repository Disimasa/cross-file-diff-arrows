import * as vscode from 'vscode';
import type { LocalDiffEntry } from './model';
import { samePath, sameUri, uriMetadata } from './model';

export const EMPTY_SCHEME = 'single-file-diff-empty';

// Subset of VS Code's built-in Git extension API v1 used by this extension.
export enum GitStatus {
  IndexModified = 0,
  IndexAdded = 1,
  IndexDeleted = 2,
  IndexRenamed = 3,
  IndexCopied = 4,
  Modified = 5,
  Deleted = 6,
  Untracked = 7,
  IntentToAdd = 9,
  TypeChanged = 11,
}

export interface GitChange {
  readonly uri: vscode.Uri;
  readonly originalUri?: vscode.Uri;
  readonly renameUri?: vscode.Uri;
  readonly status: GitStatus;
}

export interface GitRepository {
  readonly rootUri: vscode.Uri;
  readonly state: {
    readonly HEAD?: { readonly commit?: string };
    readonly indexChanges: readonly GitChange[];
    readonly workingTreeChanges: readonly GitChange[];
    readonly untrackedChanges?: readonly GitChange[];
  };
  diffBetween?(base: string, head: string): Promise<readonly GitChange[]>;
}

export interface GitApi {
  getRepository(uri: vscode.Uri): GitRepository | null | undefined;
  toGitUri(uri: vscode.Uri, ref: string): vscode.Uri;
}

export async function activateGit(): Promise<GitApi | undefined> {
  const extension = vscode.extensions.getExtension<{ getAPI(version: 1): GitApi }>('vscode.git');
  return extension && (await extension.activate()).getAPI(1);
}

function gitMetadata(uri: vscode.Uri) {
  const data = uriMetadata(uri, 'git');
  if (typeof data?.path !== 'string') return undefined;
  return { path: data.path, ref: typeof data.ref === 'string' ? data.ref : undefined };
}

export function repositoryFor(api: GitApi, input: vscode.TabInputTextDiff) {
  const data = gitMetadata(input.modified) ?? gitMetadata(input.original);
  return api.getRepository(data ? vscode.Uri.file(data.path) : input.modified);
}

function emptyUri(file: vscode.Uri): vscode.Uri {
  return file.with({ scheme: EMPTY_SCHEME, query: '', fragment: '' });
}

const indexStatuses = new Set([
  GitStatus.IndexModified, GitStatus.IndexAdded, GitStatus.IndexDeleted,
  GitStatus.IndexRenamed, GitStatus.IndexCopied,
]);
const workingStatuses = new Set([
  GitStatus.Modified, GitStatus.Deleted, GitStatus.Untracked, GitStatus.IntentToAdd,
]);

function ordered(changes: readonly GitChange[]) {
  return [...changes].sort((a, b) => a.uri.fsPath.localeCompare(b.uri.fsPath, undefined, { numeric: true }));
}

export function localEntries(api: GitApi, repository: GitRepository): LocalDiffEntry[] {
  const { indexChanges, workingTreeChanges, untrackedChanges = [] } = repository.state;
  const result: LocalDiffEntry[] = [];
  const seen = new Set<string>();
  const add = (entry: LocalDiffEntry) => {
    const key = (entry.staged ? 'index:' : 'tree:') + entry.file.toString();
    if (seen.has(key)) return;
    seen.add(key);
    result.push(entry);
  };

  for (const change of ordered(indexChanges)) {
    if (!indexStatuses.has(change.status)) continue;
    const file = change.renameUri ?? change.uri;
    add({
      file,
      left: api.toGitUri(change.originalUri ?? change.uri, 'HEAD'),
      right: change.status === GitStatus.IndexDeleted ? emptyUri(file) : api.toGitUri(file, ''),
      staged: true,
    });
  }

  for (const { uri: file, status } of ordered([...workingTreeChanges, ...untrackedChanges])) {
    if (!workingStatuses.has(status)) continue;
    const added = status === GitStatus.Untracked || status === GitStatus.IntentToAdd;
    add({
      file,
      left: added ? emptyUri(file) : api.toGitUri(file, '~'),
      right: status === GitStatus.Deleted ? emptyUri(file) : file,
      staged: false,
    });
  }
  return result;
}

export function localEntryIndex(input: vscode.TabInputTextDiff, entries: readonly LocalDiffEntry[]): number {
  const exact = entries.findIndex(entry => sameUri(entry.left, input.original) && sameUri(entry.right, input.modified));
  if (exact !== -1) return exact;

  // Only identify built-in local SCM diffs; don't hijack a commit or PR diff.
  const right = gitMetadata(input.modified);
  const left = gitMetadata(input.original);
  const staged = right?.ref === '' && left?.ref === 'HEAD';
  const working = input.modified.scheme === 'file' && (left?.ref === '~' || left?.ref === '');
  if (!staged && !working) return -1;

  const file = right?.path ?? input.modified.fsPath;
  return entries.findIndex(entry => entry.staged === staged && samePath(entry.file.fsPath, file));
}
