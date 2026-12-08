import { basename, relative, sep } from 'node:path';
import * as vscode from 'vscode';
import { GitStatus } from './git';
import type { GitApi, GitChange, GitRepository } from './git';
import { samePath, uriMetadata } from './model';
import type { PullRequestDiffEntry } from './model';

interface RemotePullRequest {
  readonly kind: 'pr';
  readonly file: vscode.Uri;
  readonly fileName: string;
  readonly number: number;
  readonly base: string;
  readonly head: string;
  readonly remoteName?: string;
}

interface CheckedOutPullRequest {
  readonly kind: 'review';
  readonly file: vscode.Uri;
  readonly root: string;
  readonly base?: string;
}

type PullRequestContext = RemotePullRequest | CheckedOutPullRequest;

enum PrStatus {
  Added = 0,
  Copied = 1,
  Deleted = 2,
  Modified = 3,
  Renamed = 4,
  TypeChanged = 5,
}

interface PrChange {
  readonly fileName: string;
  readonly status: PrStatus;
  readonly previousFileName?: string;
  readonly baseCommit?: string;
}

const prStatuses = new Set<number>([
  PrStatus.Added, PrStatus.Copied, PrStatus.Deleted, PrStatus.Modified, PrStatus.Renamed, PrStatus.TypeChanged,
]);

// Compatibility boundary: the official PR extension owns these objects and all
// authentication. Only its already-active file-list API is used here.
interface HostedPullRequest {
  readonly number?: number;
  readonly base?: { readonly sha?: string };
  readonly head?: { readonly sha?: string };
  readonly mergeBase?: string;
  readonly githubRepository?: { readonly remote?: { readonly remoteName?: string } };
  readonly fileChanges?: ReadonlyMap<string, unknown>;
  getFileChangesInfo?(repository: FolderManager['repository']): Promise<readonly unknown[] | undefined>;
}

interface FolderManager {
  readonly repository?: { readonly rootUri?: vscode.Uri };
  readonly activePullRequest?: HostedPullRequest;
  readonly gitHubRepositories?: ReadonlyArray<{
    readonly remote?: { readonly remoteName?: string };
    getPullRequest?(
      number: number, reason: string, resolve: boolean, silent: boolean,
    ): Promise<HostedPullRequest | undefined>;
  }>;
}

interface GitHubExtensionExports {
  readonly repositoriesManager?: { readonly folderManagers?: readonly FolderManager[] };
}

function isCommit(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{40,64}$/i.test(value);
}

function isGitPath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && !value.startsWith('/') && !value.includes('\\')
    && value.split('/').every(part => part && part !== '..' && part !== '.');
}

export function pullRequestContext(input: vscode.TabInputTextDiff): PullRequestContext | undefined {
  const local = uriMetadata(input.original, 'review');
  const file = input.modified.with({ scheme: 'file', query: '' });
  if (local?.base === true && !local.isOutdated && typeof local.rootPath === 'string') {
    return { kind: 'review', root: local.rootPath, base: typeof local.commit === 'string' ? local.commit : undefined, file };
  }

  const remote = uriMetadata(input.modified, 'pr') ?? uriMetadata(input.original, 'pr');
  if (remote === undefined) return undefined;
  const { prNumber, baseCommit, headCommit, remoteName, fileName } = remote;
  if (typeof prNumber !== 'number' || !Number.isSafeInteger(prNumber) || prNumber < 1
    || !isCommit(baseCommit) || !isCommit(headCommit) || !isGitPath(fileName)) return undefined;

  return {
    kind: 'pr', number: prNumber, base: baseCommit, head: headCommit, fileName, file,
    remoteName: typeof remoteName === 'string' ? remoteName : undefined,
  };
}

export function pullRequestEntryIndex(context: PullRequestContext, entries: readonly PullRequestDiffEntry[]): number {
  return entries.findIndex(entry => context.kind === 'pr'
    ? entry.fileName === context.fileName
    : samePath(entry.file.fsPath, context.file.fsPath));
}

function repositoryPath(root: vscode.Uri, file: vscode.Uri): string {
  return relative(root.fsPath, file.fsPath).split(sep).join('/');
}

const prStatusByGitStatus: Partial<Record<GitStatus, PrStatus>> = {
  [GitStatus.IndexModified]: PrStatus.Modified,
  [GitStatus.IndexAdded]: PrStatus.Added,
  [GitStatus.IndexDeleted]: PrStatus.Deleted,
  [GitStatus.IndexRenamed]: PrStatus.Renamed,
  [GitStatus.IndexCopied]: PrStatus.Copied,
  [GitStatus.Modified]: PrStatus.Modified,
  [GitStatus.Deleted]: PrStatus.Deleted,
  [GitStatus.TypeChanged]: PrStatus.TypeChanged,
};

function fromGit(root: vscode.Uri, changes: readonly GitChange[]): PrChange[] {
  return changes.flatMap(change => {
    const file = change.renameUri ?? change.uri;
    if (!file) return [];
    const fileName = repositoryPath(root, file);
    const status = prStatusByGitStatus[change.status];
    if (!isGitPath(fileName) || status === undefined) return [];

    const source = status === PrStatus.Renamed || status === PrStatus.Copied ? change.originalUri : undefined;
    return [{ fileName, status, previousFileName: source && repositoryPath(root, source) }];
  });
}

function isPrStatus(value: unknown): value is PrStatus {
  return typeof value === 'number' && prStatuses.has(value);
}

function hostedChanges(files: readonly unknown[]): PrChange[] {
  return files.flatMap(file => {
    if (file === null || typeof file !== 'object') return [];
    const { fileName, status, previousFileName, baseCommit, submoduleChange } = file as Record<string, unknown>;
    if (!isGitPath(fileName) || !isPrStatus(status) || submoduleChange) return [];
    return [{
      fileName, status,
      previousFileName: isGitPath(previousFileName) ? previousFileName : undefined,
      baseCommit: typeof baseCommit === 'string' ? baseCommit : undefined,
    }];
  });
}

function toDiffEntries(root: vscode.Uri, context: PullRequestContext, changes: readonly PrChange[], base: string): PullRequestDiffEntry[] {
  const fileAt = (name: string) => vscode.Uri.joinPath(root, ...name.split('/'));
  return changes.map(({ fileName, status, previousFileName }) => {
    const prior = (status === PrStatus.Copied || status === PrStatus.Renamed) && isGitPath(previousFileName)
      ? previousFileName : fileName;
    const file = fileAt(fileName);

    if (context.kind === 'review') {
      const review = (isBase: boolean, commit: string, name: string) => file.with({
        scheme: 'review',
        query: JSON.stringify({ path: name, commit, base: isBase, isOutdated: false, rootPath: root.path }),
      });
      return {
        file, fileName,
        left: review(true, status === PrStatus.Added ? '' : base, prior),
        right: status === PrStatus.Deleted ? review(false, '', file.path) : file,
      };
    }

    const prUri = (uri: vscode.Uri, isBase: boolean) => uri.with({
      scheme: 'pr',
      query: JSON.stringify({
        baseCommit: base, headCommit: context.head, isBase, fileName,
        prNumber: context.number, status, remoteName: context.remoteName, previousFileName,
      }),
    });
    return { file, fileName, left: prUri(fileAt(prior), true), right: prUri(file, false) };
  });
}

export function pullRequestTitle(file: string): string {
  return basename(file) + ' (Pull Request)';
}

function activeFolder(repo: GitRepository | null | undefined, context: PullRequestContext): FolderManager | undefined {
  const extension = vscode.extensions.getExtension<GitHubExtensionExports>('GitHub.vscode-pull-request-github')
    ?? vscode.extensions.getExtension<GitHubExtensionExports>('GitHub.vscode-pull-request-github-insiders');
  const folders = (extension?.isActive ? extension.exports : undefined)?.repositoriesManager?.folderManagers;
  if (!Array.isArray(folders)) return undefined;
  return (folders as readonly FolderManager[]).find(folder => {
    const root = folder.repository?.rootUri;
    return root !== undefined && (root.toString() === repo?.rootUri.toString()
      || (context.kind === 'review' && root.path === context.root));
  });
}

const cache = new Map<string, readonly PrChange[]>();
const MAX_CACHED_PULL_REQUESTS = 24;

function activeChanges(pr: HostedPullRequest | undefined, context: PullRequestContext, base: string, head: string) {
  if (!pr?.fileChanges?.size || pr.head?.sha !== head || (pr.mergeBase ?? pr.base?.sha) !== base) return [];
  if (context.kind === 'pr' && (pr.number !== context.number
    || pr.githubRepository?.remote?.remoteName !== context.remoteName)) return [];
  return hostedChanges([...pr.fileChanges.values()]);
}

async function remoteChanges(folder: FolderManager | undefined, context: RemotePullRequest, base: string, head: string) {
  const remote = folder?.gitHubRepositories?.find(repository => repository.remote?.remoteName === context.remoteName);
  if (!remote?.getPullRequest) return [];
  try {
    const pr = await remote.getPullRequest(context.number, 'Cross-File Diff Arrows', true, true);
    if (pr?.head?.sha !== head) return [];
    const files = pr.fileChanges?.size ? [...pr.fileChanges.values()] : await pr.getFileChangesInfo?.(folder?.repository);
    return hostedChanges(files ?? []).filter(file => file.baseCommit === base);
  } catch {
    // The PR extension may be offline or signed out. Keep native navigation.
    return [];
  }
}

export async function pullRequestEntries(api: GitApi, context: PullRequestContext): Promise<PullRequestDiffEntry[]> {
  const repo = api.getRepository(context.file);
  const folder = activeFolder(repo, context);
  const root = repo?.rootUri ?? folder?.repository?.rootUri;
  if (!root) return [];
  const active = folder?.activePullRequest;
  let base = context.base;
  let head = context.kind === 'pr' ? context.head : repo?.state.HEAD?.commit;
  if (context.kind === 'review' && isCommit(active?.head?.sha)) {
    head = active.head.sha;
    if (!isCommit(base)) base = active.mergeBase ?? active.base?.sha;
  }
  if (!isCommit(base) || !isCommit(head)) return [];

  const key = JSON.stringify([root.toString(), context.kind, base, head,
    context.kind === 'pr' ? [context.number, context.remoteName] : null]);
  const cached = cache.get(key);
  if (cached) return toDiffEntries(root, context, cached, base);

  // Prefer GitHub's already-loaded file order, then local Git, then the official
  // extension's remote file list if the relevant commits are not fetched.
  let changes = activeChanges(active, context, base, head);
  if (!changes.length && repo?.diffBetween) {
    try {
      changes = fromGit(root, await repo.diffBetween(base, head));
    } catch {
      // Expected for an unfetched PR.
    }
  }
  if (!changes.length && context.kind === 'pr') changes = await remoteChanges(folder, context, base, head);
  if (!changes.length) return [];

  if (cache.size >= MAX_CACHED_PULL_REQUESTS) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, changes);
  return toDiffEntries(root, context, changes, base);
}
