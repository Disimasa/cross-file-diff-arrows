import * as vscode from 'vscode';
import { sameDiff } from './diff-editor';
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
}

export class BoundaryHint implements vscode.Disposable {
  private readonly decoration = vscode.window.createTextEditorDecorationType({});
  private pending: PendingHint | undefined;

  confirms(input: vscode.TabInputTextDiff, editor: vscode.TextEditor, selection: vscode.Selection, direction: Direction): boolean {
    const hint = this.pending;
    return hint?.editor === editor && hint.direction === direction
      && hint.column === vscode.window.tabGroups.activeTabGroup.viewColumn
      && sameDiff(input, hint.input)
      && hint.documentVersion === editor.document.version
      && hint.line === selection.active.line
      && hint.character === (selection.active.character ?? 0);
  }

  show(input: vscode.TabInputTextDiff, editor: vscode.TextEditor, selection: vscode.Selection, direction: Direction): void {
    this.clear();
    const { line, character = 0 } = selection.active;
    // Prefer a blank line directly below the change if it is already visible.
    // Otherwise keep the callout at the start of the active changed line.
    const next = line + 1;
    const blankBelow = next < editor.document.lineCount
      && editor.visibleRanges.some(range => range.start.line <= next && range.end.line >= next)
      && editor.document.lineAt(next).isEmptyOrWhitespace;
    const marker = editor.document.lineAt(blankBelow ? next : line);
    const start = marker.range.start;
    const end = marker.text.length ? start.translate(0, 1) : start;
    const label = direction === 1 ? 'Click again for next file →' : '← Click again for previous file';
    this.pending = {
      input, editor, line, character, direction, documentVersion: editor.document.version,
      column: vscode.window.tabGroups.activeTabGroup.viewColumn,
      timer: setTimeout(() => this.clear(), 4_000),
    };
    editor.setDecorations(this.decoration, [{
      range: new vscode.Range(start, end),
      renderOptions: {
        before: {
          contentText: '\u00a0▏ ' + label + '\u00a0',
          margin: '0 0.75em 0 0',
          fontWeight: '600',
          color: new vscode.ThemeColor('editorWidget.foreground'),
          backgroundColor: new vscode.ThemeColor('editorWidget.background'),
          border: '1px solid',
          borderColor: new vscode.ThemeColor('focusBorder'),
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
