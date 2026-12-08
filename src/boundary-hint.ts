import { basename } from 'node:path';
import * as vscode from 'vscode';
import { sameDiff } from './diff-editor';
import type { PreparedDiff } from './diff-editor';
import type { Direction } from './model';

interface PendingHint {
  readonly input: vscode.TabInputTextDiff;
  readonly editor: vscode.TextEditor;
  readonly column: vscode.ViewColumn;
  readonly direction: Direction;
  readonly documentVersion: number;
  readonly line: number;
  readonly character: number;
  readonly timer: ReturnType<typeof setTimeout>;
  readonly preview: PreparedDiff;
  dismiss(): void;
}

export class BoundaryHint implements vscode.Disposable {
  private pending: PendingHint | undefined;

  take(input: vscode.TabInputTextDiff, editor: vscode.TextEditor, selection: vscode.Selection, direction: Direction): PreparedDiff | undefined {
    const hint = this.pending;
    const matches = hint?.editor === editor && hint.direction === direction
      && hint.column === vscode.window.tabGroups.activeTabGroup.viewColumn
      && sameDiff(input, hint.input)
      && hint.documentVersion === editor.document.version
      && hint.line === selection.active.line
      && hint.character === (selection.active.character ?? 0);
    this.clear();
    return matches ? hint?.preview : undefined;
  }

  show(
    input: vscode.TabInputTextDiff, editor: vscode.TextEditor, selection: vscode.Selection,
    direction: Direction, preview: PreparedDiff,
  ): void {
    this.clear();
    const { line, character = 0 } = selection.active;
    const label = basename(preview.entry.file.fsPath).replace(/[\x00-\x1f\x7f]/g, ' ');
    const title = direction === 1 ? 'Next file: ' + label : 'Previous file: ' + label;
    const instruction = direction === 1 ? 'Click the down arrow again' : 'Click the up arrow again';
    let dismiss!: () => void;
    const visible = new Promise<void>(resolve => { dismiss = resolve; });
    this.pending = {
      input, editor, line, character, direction, documentVersion: editor.document.version,
      column: vscode.window.tabGroups.activeTabGroup.viewColumn,
      timer: setTimeout(() => this.clear(), 4_000), preview, dismiss,
    };
    // A native notification sits outside the code and respects the theme.
    // Mark progress as determinate immediately so there is no moving spinner.
    void Promise.resolve(vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification, title,
    }, progress => {
      progress.report({ increment: 100, message: instruction });
      return visible;
    })).catch(() => undefined);
  }

  activeEditorChanged(editor: vscode.TextEditor | undefined): void {
    if (this.pending && this.pending.editor !== editor) this.clear();
  }

  selectionChanged(event: vscode.TextEditorSelectionChangeEvent): void {
    if (this.pending?.editor === event.textEditor
      && (event.kind === vscode.TextEditorSelectionChangeKind.Mouse
        || event.kind === vscode.TextEditorSelectionChangeKind.Keyboard)) this.clear();
  }

  clear(): void {
    if (!this.pending) return;
    const { timer, dismiss } = this.pending;
    this.pending = undefined;
    clearTimeout(timer);
    dismiss();
  }

  dispose(): void {
    this.clear();
  }
}
