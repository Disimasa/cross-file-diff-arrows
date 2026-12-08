import * as vscode from 'vscode';
import { sameDiff } from './diff-editor';
import type { Direction } from './model';

interface PendingHint {
  readonly input: vscode.TabInputTextDiff;
  readonly editor: vscode.TextEditor;
  readonly column: vscode.ViewColumn;
  readonly direction: Direction;
  readonly line: number;
  readonly character: number;
  readonly timer: ReturnType<typeof setTimeout>;
}

export class BoundaryHint implements vscode.Disposable {
  private readonly decoration = vscode.window.createTextEditorDecorationType({});
  private pending: PendingHint | undefined;

  confirms(input: vscode.TabInputTextDiff, editor: vscode.TextEditor, selection: vscode.Selection, direction: Direction): boolean {
    const hint = this.pending;
    return hint?.editor === editor && hint.direction === direction
      && hint.column === vscode.window.tabGroups.activeTabGroup.viewColumn
      && sameDiff(input, hint.input)
      && hint.line === selection.active.line
      && hint.character === (selection.active.character ?? 0);
  }

  show(input: vscode.TabInputTextDiff, editor: vscode.TextEditor, selection: vscode.Selection, direction: Direction): void {
    this.clear();
    const { line, character = 0 } = selection.active;
    const end = editor.document.lineAt(line).range.end;
    this.pending = {
      input, editor, line, character, direction,
      column: vscode.window.tabGroups.activeTabGroup.viewColumn,
      timer: setTimeout(() => this.clear(), 4_000),
    };
    editor.setDecorations(this.decoration, [{
      range: new vscode.Range(end, end),
      renderOptions: {
        after: {
          contentText: direction === 1 ? 'Click again for next file →' : '← Click again for previous file',
          margin: '0 0 0 1.4em',
          color: new vscode.ThemeColor('editorHoverWidget.foreground'),
          backgroundColor: new vscode.ThemeColor('editorHoverWidget.background'),
          border: '1px solid',
          borderColor: new vscode.ThemeColor('editorHoverWidget.border'),
          textDecoration: 'none',
        },
      },
    }]);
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
    const { editor, timer } = this.pending;
    this.pending = undefined;
    clearTimeout(timer);
    editor.setDecorations(this.decoration, []);
  }

  dispose(): void {
    this.clear();
    this.decoration.dispose();
  }
}
