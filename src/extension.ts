import { basename } from 'node:path';
import * as vscode from 'vscode';
import { BoundaryHint } from './boundary-hint';
import { visibleBoundary } from './change-edges';
import { activeDiff, modifiedEditor, openAtEdge, sameDiff, stepAndReadLine, stepWithinFile } from './diff-editor';
import { EMPTY_SCHEME, activateGit, localEntries, localEntryIndex, repositoryFor } from './git';
import type { GitApi } from './git';
import { NativeToolbar } from './native-toolbar';
import { activeChangeBlocks, changeBlocks, changeInDirection, selectBlock } from './line-diff';
import { copyCurrentPullRequestLink, openPullRequestLink } from './pr-links';
import { crossedBoundary, sameUri } from './model';
import type { DiffEntry, Direction } from './model';
import { pullRequestContext, pullRequestEntries, pullRequestEntryIndex, pullRequestTitle } from './pull-requests';

interface NavigationSession {
  readonly entries: ReadonlyArray<{ readonly entry: DiffEntry; readonly title: string }>;
  readonly index: number;
  readonly isPullRequest: boolean;
}

async function navigationSession(api: GitApi, input: vscode.TabInputTextDiff): Promise<NavigationSession> {
  const pr = pullRequestContext(input);
  if (pr) {
    const entries = await pullRequestEntries(api, pr);
    return {
      entries: entries.map(entry => ({ entry, title: pullRequestTitle(entry.fileName) })),
      index: pullRequestEntryIndex(pr, entries),
      isPullRequest: true,
    };
  }

  const repository = repositoryFor(api, input);
  const entries = repository ? localEntries(api, repository) : [];
  return {
    entries: entries.map(entry => ({
      entry,
      title: basename(entry.file.fsPath) + (entry.staged ? ' (Index)' : ' (Working Tree)'),
    })),
    index: localEntryIndex(input, entries),
    isPullRequest: false,
  };
}

async function navigate(hint: BoundaryHint, useOwnDiff: boolean, direction: Direction, origin?: vscode.Uri): Promise<void> {
  const input = activeDiff();
  if (!input) return;
  if (origin?.scheme && !sameUri(origin, input.original) && !sameUri(origin, input.modified)) return;

  const editor = modifiedEditor(input);
  const ownBlocks = useOwnDiff && editor ? await activeChangeBlocks(input, editor) : undefined;
  if (!sameDiff(activeDiff(), input)) return;
  if (useOwnDiff) {
    if (!editor || !ownBlocks) {
      vscode.window.setStatusBarMessage('Git Diff: change list unavailable in experimental mode.', 2500);
      return;
    }
    const next = changeInDirection(ownBlocks, editor.selection.active.line, direction);
    if (next) {
      hint.clear();
      selectBlock(editor, next);
      return;
    }
    if (!ownBlocks.length) return;
  }

  const api = await activateGit();
  if (!sameDiff(activeDiff(), input)) return;
  const session: NavigationSession = api ? await navigationSession(api, input)
    : { entries: [], index: -1, isPullRequest: false };
  if (!sameDiff(activeDiff(), input)) return;
  const { entries, index, isPullRequest } = session;
  if (index < 0) {
    hint.clear();
    if (isPullRequest) {
      vscode.window.setStatusBarMessage('Git Diff: PR file list unavailable. Try checking out the PR and opening a modified file.', 3500);
    }
    if (useOwnDiff && editor) {
      const wrapped = direction === 1 ? ownBlocks?.[0] : ownBlocks?.at(-1);
      if (wrapped) selectBlock(editor, wrapped);
    } else {
      await stepWithinFile(direction);
    }
    return;
  }
  if (!editor) return;
  const before = editor.selection;
  const confirmed = hint.confirms(input, editor, before, direction);
  hint.clear();
  const adjacent = index + direction;
  if (!confirmed) {
    const atEdge = useOwnDiff || visibleBoundary(input, editor, direction);
    if (atEdge !== true) {
      const after = await stepAndReadLine(input, editor, direction);
      if (after === undefined || !crossedBoundary(before.active.line, after, direction)) return;
      editor.selection = before;
      editor.revealRange(before);
    }
    if (entries[adjacent]) {
      hint.show(input, editor, before, direction);
      return;
    }
  }

  for (let i = adjacent; i >= 0 && i < entries.length; i += direction) {
    const candidate = entries[i];
    if (!candidate) break;
    const exactTarget = useOwnDiff ? async (original: vscode.TextDocument, modified: vscode.TextDocument) => {
      const blocks = await changeBlocks(original, modified);
      return (direction === 1 ? blocks?.[0] : blocks?.at(-1))?.start;
    } : undefined;
    if (await openAtEdge(candidate.entry, candidate.title, direction, input, exactTarget) !== 'skip') return;
  }

  if (sameDiff(activeDiff(), input)) {
    vscode.window.setStatusBarMessage(direction === 1 ? 'Git Diff: last change' : 'Git Diff: first change', 1800);
  }
}

async function pastePullRequestLink(): Promise<void> {
  const value = await vscode.window.showInputBox({
    title: 'Open PR Diff Link',
    prompt: 'Paste a Cross-File Diff Arrows link from a review finding.',
    placeHolder: 'vscode://disimasar.cross-file-diff-arrows/open-pr-file?…',
    ignoreFocusOut: true,
  });
  if (value) await openPullRequestLink(value);
}

export function activate(context: vscode.ExtensionContext): void {
  const hint = new BoundaryHint();
  let busy = false;
  const run = async (direction: Direction, origin?: vscode.Uri) => {
    if (busy) return;
    busy = true;
    try {
      await navigate(hint, toolbar.active, direction, origin);
    } catch (error) {
      void vscode.window.showWarningMessage('Git Diff navigation: ' + (error instanceof Error ? error.message : String(error)));
    } finally {
      busy = false;
    }
  };

  const toolbar = new NativeToolbar(run);
  toolbar.update();
  context.subscriptions.push(
    hint,
    toolbar,
    vscode.workspace.onDidChangeConfiguration(event => {
      if (event.affectsConfiguration('crossFileDiffArrows.experimentalNativeToolbar')) toolbar.update();
    }),
    vscode.window.tabGroups.onDidChangeTabs(() => toolbar.update()),
    vscode.window.onDidChangeActiveTextEditor(editor => {
      hint.activeEditorChanged(editor);
      toolbar.update();
    }),
    vscode.window.onDidChangeTextEditorSelection(event => hint.selectionChanged(event)),
    vscode.workspace.registerTextDocumentContentProvider(EMPTY_SCHEME, { provideTextDocumentContent: () => '' }),
    vscode.window.registerUriHandler({ handleUri: openPullRequestLink }),
    vscode.commands.registerCommand('singleFileDiffArrows.copyPullRequestLink', copyCurrentPullRequestLink),
    vscode.commands.registerCommand('singleFileDiffArrows.openPullRequestLink', pastePullRequestLink),
    vscode.commands.registerCommand('singleFileDiffArrows.previous', (origin?: vscode.Uri) => run(-1, origin)),
    vscode.commands.registerCommand('singleFileDiffArrows.next', (origin?: vscode.Uri) => run(1, origin)),
  );
}
