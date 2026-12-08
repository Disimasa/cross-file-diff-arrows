import { setTimeout as pause } from 'node:timers/promises';
import * as vscode from 'vscode';
import { changeEdges } from './change-edges';
import { sameUri } from './model';
import type { DiffEntry, Direction } from './model';

const nativeCommand: Record<Direction, string> = {
  1: 'workbench.action.compareEditor.nextChange',
  [-1]: 'workbench.action.compareEditor.previousChange',
};

export function stepWithinFile(direction: Direction): Thenable<unknown> {
  return vscode.commands.executeCommand(nativeCommand[direction]);
}

export function activeDiff(): vscode.TabInputTextDiff | undefined {
  const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
  return input instanceof vscode.TabInputTextDiff ? input : undefined;
}

export function sameDiff(a: vscode.TabInputTextDiff | undefined, b: vscode.TabInputTextDiff): boolean {
  return a !== undefined && sameUri(a.original, b.original) && sameUri(a.modified, b.modified);
}

export function modifiedEditor(input: vscode.TabInputTextDiff): vscode.TextEditor | undefined {
  const active = vscode.window.activeTextEditor;
  if (active && sameUri(active.document.uri, input.modified)) return active;

  const editors = vscode.window.visibleTextEditors.filter(editor => sameUri(editor.document.uri, input.modified));
  const column = vscode.window.tabGroups.activeTabGroup.viewColumn;
  return editors.find(editor => editor.viewColumn === column) ?? (editors.length === 1 ? editors[0] : undefined);
}

export async function stepAndReadLine(
  input: vscode.TabInputTextDiff, editor: vscode.TextEditor, direction: Direction,
) {
  const before = editor.selection.active.line;
  await stepWithinFile(direction);

  // The host sends selection updates asynchronously. A one-hunk file can
  // wrap to the same selection, in which case there is no update to await.
  for (let attempt = 0; attempt < 10 && editor.selection.active.line === before; attempt++) {
    await pause(15);
    if (!sameDiff(activeDiff(), input)) return undefined;
  }
  return sameDiff(activeDiff(), input) ? editor.selection.active.line : undefined;
}

type EdgeFinder = (original: vscode.TextDocument, modified: vscode.TextDocument) => Promise<number | undefined>;

export interface PreparedDiff {
  readonly entry: DiffEntry;
  readonly title: string;
  readonly direction: Direction;
  readonly left: vscode.TextDocument;
  readonly right: vscode.TextDocument;
  readonly leftVersion: number;
  readonly rightVersion: number;
  readonly line: number;
  readonly exact: boolean;
  readonly exactTarget?: EdgeFinder;
}

export async function prepareDiff(
  entry: DiffEntry, title: string, direction: Direction, current: vscode.TabInputTextDiff,
  exactTarget?: EdgeFinder,
): Promise<PreparedDiff | 'skip' | 'interrupted'> {
  let left: vscode.TextDocument;
  let right: vscode.TextDocument;
  try {
    [left, right] = await Promise.all([
      vscode.workspace.openTextDocument(entry.left),
      vscode.workspace.openTextDocument(entry.right),
    ]);
  } catch {
    return 'skip';
  }
  if (!sameDiff(activeDiff(), current)) return 'interrupted';
  if (left.getText() === right.getText()) return 'skip';

  const leftVersion = left.version;
  const rightVersion = right.version;
  const edges = exactTarget ? undefined : changeEdges(left, right);
  const target = exactTarget ? await exactTarget(left, right) : edges && (direction === 1 ? edges.first : edges.last);
  if (!sameDiff(activeDiff(), current) || left.version !== leftVersion || right.version !== rightVersion) return 'interrupted';
  if (exactTarget && target === undefined) return 'skip';
  return {
    entry, title, direction, left, right, leftVersion, rightVersion,
    line: target ?? (direction === 1 ? right.lineCount - 1 : 0), exact: target !== undefined, exactTarget,
  };
}

export async function openPreparedDiff(prepared: PreparedDiff, current: vscode.TabInputTextDiff): Promise<void> {
  const group = vscode.window.tabGroups.activeTabGroup;
  const from = group.activeTab;
  if (!from || !sameDiff(activeDiff(), current)) return;

  if (prepared.left.isClosed || prepared.right.isClosed
    || prepared.left.version !== prepared.leftVersion || prepared.right.version !== prepared.rightVersion) {
    const refreshed = await prepareDiff(prepared.entry, prepared.title, prepared.direction, current, prepared.exactTarget);
    if (typeof refreshed === 'string') return;
    prepared = refreshed;
  }
  if (vscode.window.tabGroups.activeTabGroup.activeTab !== from || !sameDiff(activeDiff(), current)) return;

  const { entry, title, direction, right, exact, line } = prepared;
  const observedSource = group.viewColumn;
  await vscode.commands.executeCommand('vscode.diff', entry.left, entry.right, title, {
    viewColumn: observedSource,
    preview: true,
    selection: new vscode.Range(line, 0, line, 0),
  } satisfies vscode.TextDocumentShowOptions);

  const activeGroup = vscode.window.tabGroups.activeTabGroup;
  const destination = activeGroup.activeTab;
  const input = activeDiff();
  if (activeGroup.viewColumn !== observedSource || !destination || destination === from
    || !input || !sameUri(input.modified, entry.right) || !sameUri(input.original, entry.left)) return;

  // A preview may already have been replaced by VS Code. Only close the
  // specific source tab if it still exists; never touch dirty or pinned tabs.
  if (!from.isDirty && !from.isPinned && activeGroup.tabs.includes(from)) {
    await vscode.window.tabGroups.close(from, true);
  }
  if (exact) return;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (!sameDiff(activeDiff(), input)) return;
    const editor = modifiedEditor(input);
    if (editor) {
      const after = await stepAndReadLine(input, editor, direction);
      if (after === undefined || after !== line || right.lineCount === 1) return;
    }
    await pause(50);
  }
}
