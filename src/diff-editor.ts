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

type OpenResult = 'opened' | 'skip' | 'interrupted';

export async function openAtEdge(
  entry: DiffEntry, title: string, direction: Direction, current: vscode.TabInputTextDiff,
  exactTarget?: (original: vscode.TextDocument, modified: vscode.TextDocument) => Promise<number | undefined>,
): Promise<OpenResult> {
  let left: vscode.TextDocument;
  let right: vscode.TextDocument;
  try {
    [left, right] = await Promise.all([
      vscode.workspace.openTextDocument(entry.left),
      vscode.workspace.openTextDocument(entry.right),
    ]);
  } catch {
    // Binary or otherwise unreadable, so try the next candidate.
    return 'skip';
  }
  if (!sameDiff(activeDiff(), current)) return 'interrupted';
  if (left.getText() === right.getText()) return 'skip';

  const edges = exactTarget ? undefined : changeEdges(left, right);
  const target = exactTarget ? await exactTarget(left, right) : edges && (direction === 1 ? edges.first : edges.last);
  if (!sameDiff(activeDiff(), current)) return 'interrupted';
  if (exactTarget && target === undefined) return 'skip';
  const line = target ?? (direction === 1 ? right.lineCount - 1 : 0);
  const options: vscode.TextDocumentShowOptions = {
    viewColumn: vscode.window.tabGroups.activeTabGroup.viewColumn,
    preview: true,
    selection: new vscode.Range(line, 0, line, 0),
  };
  await vscode.commands.executeCommand('vscode.diff', entry.left, entry.right, title, options);

  const input = activeDiff();
  if (!input || !sameUri(input.modified, entry.right) || !sameUri(input.original, entry.left)) {
    return 'interrupted';
  }
  // A known edge is the initial selection, so there's no sentinel jump.
  if (target !== undefined) return 'opened';

  // Diff computation may lag behind opening the editor. Retry until the
  // native command moves off the sentinel edge (or the file has one line).
  for (let attempt = 0; attempt < 4; attempt++) {
    if (!sameDiff(activeDiff(), input)) return 'interrupted';
    const editor = modifiedEditor(input);
    if (editor) {
      const after = await stepAndReadLine(input, editor, direction);
      if (after === undefined) return 'interrupted';
      if (after !== line || right.lineCount === 1) break;
    }
    await pause(50);
  }
  return 'opened';
}
