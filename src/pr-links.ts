import * as vscode from 'vscode';
import { activateGit } from './git';
import { sameUri, uriMetadata } from './model';
import { isHead, isRepositoryPath, formatPullRequestLink, parsePullRequestLink } from './pr-link-format';
import type { PullRequestLink } from './pr-link-format';
import { pullRequestContext, pullRequestEntries, pullRequestTitle } from './pull-requests';

interface Remote {
  readonly host?: string;
  readonly owner?: string;
  readonly repositoryName?: string;
  readonly remoteName?: string;
}

interface PullRequestModel {
  readonly number?: number;
  readonly head?: { readonly sha?: string };
  readonly base?: { readonly sha?: string };
  readonly mergeBase?: string;
  readonly githubRepository?: { readonly remote?: Remote };
}

interface Folder {
  readonly repository?: { readonly rootUri?: vscode.Uri };
  readonly activePullRequest?: PullRequestModel;
  readonly gitHubRepositories?: ReadonlyArray<{ readonly remote?: Remote }>;
}

interface GitHubExtensionExports {
  readonly repositoriesManager?: { readonly folderManagers?: readonly Folder[] };
}

type Context = NonNullable<ReturnType<typeof pullRequestContext>>;
type RemoteContext = Extract<Context, { kind: 'pr' }>;

interface Source {
  readonly root: vscode.Uri;
  readonly context: RemoteContext;
  readonly owner: string;
  readonly repo: string;
  readonly open?: { readonly input: vscode.TabInputTextDiff; readonly group: vscode.ViewColumn };
}

function folders(): readonly Folder[] {
  const installed = ['GitHub.vscode-pull-request-github', 'GitHub.vscode-pull-request-github-insiders'];
  for (const id of installed) {
    const extension = vscode.extensions.getExtension<GitHubExtensionExports>(id);
    const managers = extension?.isActive ? extension.exports?.repositoriesManager?.folderManagers : undefined;
    if (Array.isArray(managers)) return managers as readonly Folder[];
  }
  return [];
}

function githubIdentity(remote: Remote | undefined): { owner: string; repo: string } | undefined {
  const host = remote?.host;
  const owner = remote?.owner;
  const repo = remote?.repositoryName;
  return typeof host === 'string' && ['github.com', 'ssh.github.com'].includes(host.toLowerCase())
    && typeof owner === 'string' && owner.length > 0 && typeof repo === 'string' && repo.length > 0
    ? { owner, repo } : undefined;
}

function remoteSources(): Source[] {
  const repos = folders();
  const sources: Source[] = [];

  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      const input = tab.input;
      if (!(input instanceof vscode.TabInputTextDiff)
        || input.original.scheme !== 'pr' || input.modified.scheme !== 'pr') continue;
      const context = pullRequestContext(input);
      const leftMeta = uriMetadata(input.original, 'pr');
      const rightMeta = uriMetadata(input.modified, 'pr');
      if (context?.kind !== 'pr' || !isRepositoryPath(context.fileName) || !context.remoteName
        || leftMeta?.isBase !== true || rightMeta?.isBase !== false
        || leftMeta.fileName !== context.fileName || leftMeta.prNumber !== context.number
        || leftMeta.remoteName !== context.remoteName || leftMeta.headCommit !== context.head
        || leftMeta.baseCommit !== context.base) continue;

      for (const folder of repos) {
        const root = folder.repository?.rootUri;
        if (!root || !sameUri(vscode.Uri.joinPath(root, ...context.fileName.split('/')), context.file)) continue;
        const remote = folder.gitHubRepositories?.find(git => git.remote?.remoteName === context.remoteName)?.remote;
        const identity = githubIdentity(remote);
        if (identity) sources.push({ ...identity, root, context, open: { input, group: group.viewColumn } });
      }
    }
  }

  return sources;
}

function activeSources(fileName: string): Source[] {
  const sources: Source[] = [];
  for (const folder of folders()) {
    const root = folder.repository?.rootUri;
    const active = folder.activePullRequest;
    const remote = active?.githubRepository?.remote;
    const identity = githubIdentity(remote);
    const base = active?.mergeBase ?? active?.base?.sha;
    const head = active?.head?.sha;
    const number = active?.number;
    if (!root || !identity || !remote?.remoteName || !isHead(base) || !isHead(head)
      || typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1) continue;
    const file = vscode.Uri.joinPath(root, ...fileName.split('/'));
    sources.push({
      ...identity, root,
      // Use the official PR provider, not the working tree; line numbers in
      // review findings refer to the committed PR head, even after checkout.
      context: { kind: 'pr', file, fileName, number, base, head, remoteName: remote.remoteName },
    });
  }
  return sources;
}

function matches(source: Source, link: PullRequestLink): boolean {
  return source.owner.toLowerCase() === link.owner.toLowerCase()
    && source.repo.toLowerCase() === link.repo.toLowerCase()
    && source.context.number === link.pr
    && (!link.head || source.context.head.toLowerCase() === link.head);
}

function uniqueRevision(sources: readonly Source[]): boolean {
  return new Set(sources.map(source => JSON.stringify([source.root.toString(), source.context.head]))).size === 1;
}

function preferredSource(sources: readonly Source[], link: PullRequestLink): Source | undefined {
  if (!uniqueRevision(sources)) return undefined;
  return sources.find(source => source.open && source.context.fileName === link.path
    && source.open.group === vscode.window.tabGroups.activeTabGroup.viewColumn)
    ?? sources.find(source => source.open && source.context.fileName === link.path) ?? sources[0];
}

export async function openPullRequestLink(input: vscode.Uri | string): Promise<void> {
  const link = parsePullRequestLink(input);
  if (!link) {
    void vscode.window.showWarningMessage('Cross-File Diff Arrows: invalid PR diff link. Only right-side line links are supported.');
    return;
  }
  try {
    const candidates = [...remoteSources(), ...activeSources(link.path)].filter(source => matches(source, link));
    const source = preferredSource(candidates, link);
    if (!source) {
      void vscode.window.showWarningMessage(candidates.length
        ? 'Cross-File Diff Arrows: that PR matches more than one open revision or workspace. Close the other diff or use a link with its head commit.'
        : 'Cross-File Diff Arrows: open a diff for the matching PR in GitHub Pull Requests first.');
      return;
    }
    let left: vscode.Uri;
    let right: vscode.Uri;
    let group: vscode.ViewColumn;
    if (source.open && source.context.fileName === link.path) {
      left = source.open.input.original;
      right = source.open.input.modified;
      group = source.open.group;
    } else {
      const api = await activateGit();
      const entry = api && (await pullRequestEntries(api, source.context)).find(file => file.fileName === link.path);
      if (!entry || entry.left.scheme !== 'pr' || entry.right.scheme !== 'pr') {
        void vscode.window.showWarningMessage('Cross-File Diff Arrows: this file is not available in the matching PR diff.');
        return;
      }
      ({ left, right } = entry);
      group = source.open?.group ?? vscode.window.tabGroups.activeTabGroup.viewColumn;
    }

    if (uriMetadata(right, 'pr')?.status === 2) {
      void vscode.window.showWarningMessage('Cross-File Diff Arrows: this file was deleted, so it has no PR head lines.');
      return;
    }
    const document = await vscode.workspace.openTextDocument(right);
    const line = link.line - 1;
    if (line >= document.lineCount) {
      void vscode.window.showWarningMessage('Cross-File Diff Arrows: the requested line is outside the PR head file.');
      return;
    }
    await vscode.commands.executeCommand('vscode.diff', left, right, pullRequestTitle(link.path), {
      viewColumn: group, preview: false, selection: new vscode.Range(line, 0, line, 0),
    } satisfies vscode.TextDocumentShowOptions);
  } catch {
    void vscode.window.showWarningMessage('Cross-File Diff Arrows: GitHub Pull Requests could not open this diff.');
  }
}

export async function copyCurrentPullRequestLink(): Promise<void> {
  const tab = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  const editor = vscode.window.activeTextEditor;
  const source = tab instanceof vscode.TabInputTextDiff && editor && sameUri(editor.document.uri, tab.modified)
    ? remoteSources().find(candidate => candidate.open && sameUri(candidate.open.input.original, tab.original)
      && sameUri(candidate.open.input.modified, tab.modified)) : undefined;
  if (!source || !editor || uriMetadata(editor.document.uri, 'pr')?.status === 2) {
    void vscode.window.showWarningMessage('Cross-File Diff Arrows: select a line on the right side of an open GitHub PR diff first.');
    return;
  }
  const link: PullRequestLink = {
    owner: source.owner, repo: source.repo, pr: source.context.number, head: source.context.head,
    path: source.context.fileName, line: editor.selection.active.line + 1,
  };
  await vscode.env.clipboard.writeText(formatPullRequestLink(link, vscode.env.uriScheme));
  vscode.window.setStatusBarMessage('Git Diff: PR diff link copied', 2000);
}
