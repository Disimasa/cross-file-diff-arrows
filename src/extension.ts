import { basename } from 'node:path';
import * as vscode from 'vscode';
import { BoundaryHint } from './boundary-hint';
import { visibleBoundary } from './change-edges';
import { activeDiff, modifiedEditor, openAtEdge, sameDiff, stepAndReadLine, stepWithinFile } from './diff-editor';
import { EMPTY_SCHEME, activateGit, localEntries, localEntryIndex, repositoryFor } from './git';
import type { GitApi } from './git';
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

async function navigate(hint: BoundaryHint, direction: Direction, origin?: vscode.Uri): Promise<void> {
  const input = activeDiff();
  if (!input) return;
  if (origin?.scheme && !sameUri(origin, input.original) && !sameUri(origin, input.modified)) return;

  const api = await activateGit();
  if (!api || !sameDiff(activeDiff(), input)) return;
  const { entries, index, isPullRequest } = await navigationSession(api, input);
  if (!sameDiff(activeDiff(), input)) return;
  if (index < 0) {
    hint.clear();
    if (isPullRequest) {
      vscode.window.setStatusBarMessage('Git Diff: PR file list unavailable. Try checking out the PR and opening a modified file.', 3500);
    }
    await stepWithinFile(direction);
    return;
  }

  const editor = modifiedEditor(input);
  if (!editor) return;
  const before = editor.selection;
  const confirmed = hint.confirms(input, editor, before, direction);
  hint.clear();
  const adjacent = index + direction;
  if (!confirmed) {
    const atEdge = visibleBoundary(input, editor, direction);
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
    if (await openAtEdge(candidate.entry, candidate.title, direction, input) !== 'skip') return;
  }

  if (sameDiff(activeDiff(), input)) {
    vscode.window.setStatusBarMessage(direction === 1 ? 'Git Diff: last change' : 'Git Diff: first change', 1800);
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const hint = new BoundaryHint();
  let busy = false;
  const run = (direction: Direction) => async (origin?: vscode.Uri) => {
    if (busy) return;
    busy = true;
    try {
      await navigate(hint, direction, origin);
    } catch (error) {
      void vscode.window.showWarningMessage('Git Diff navigation: ' + (error instanceof Error ? error.message : String(error)));
    } finally {
      busy = false;
    }
  };

  context.subscriptions.push(
    hint,
    vscode.window.onDidChangeActiveTextEditor(editor => hint.activeEditorChanged(editor)),
    vscode.window.onDidChangeTextEditorSelection(event => hint.selectionChanged(event)),
    vscode.workspace.registerTextDocumentContentProvider(EMPTY_SCHEME, { provideTextDocumentContent: () => '' }),
    vscode.commands.registerCommand('singleFileDiffArrows.previous', run(-1)),
    vscode.commands.registerCommand('singleFileDiffArrows.next', run(1)),
  );
}
